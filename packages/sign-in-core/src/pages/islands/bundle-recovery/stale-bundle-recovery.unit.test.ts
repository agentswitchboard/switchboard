import { expect, it, vi } from 'vitest';

import { createStaleBundleRecovery } from './stale-bundle-recovery';

it('shares a probe and reserves one automatic reload across documents per transition', async () => {
	const reload = vi.fn();
	const fetchVersion = vi.fn(async () => 'new');
	const values = new Map<string, string>();
	const storage = {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => values.set(key, value),
	};
	const options = { currentVersion: 'old', reload, fetchVersion, storage };
	const recovery = createStaleBundleRecovery(options);
	const notify = vi.fn();
	recovery.subscribe(notify);
	const first = recovery.reportChunkLoadFailure();
	expect(recovery.reportChunkLoadFailure()).toBe(first);
	expect(await first).toBe(true);
	expect(await recovery.reportChunkLoadFailure()).toBe(true);
	expect(fetchVersion).toHaveBeenCalledOnce();
	expect(notify).toHaveBeenCalledOnce();
	expect(values.get('sb:stale-bundle-reloaded')).toBe('old->new');
	expect(reload).toHaveBeenCalledOnce();
	const again = createStaleBundleRecovery(options);
	expect(await again.reportChunkLoadFailure()).toBe(true);
	expect(again.getSnapshot()).toEqual({ stale: true, nextVersion: 'new' });
	expect(reload).toHaveBeenCalledOnce();
	again.reloadNow();
	expect(reload).toHaveBeenCalledTimes(2);
});

it.each(['offline', 'same', 'missing', 'unversioned', 'network', '503'])(
	'does not infer staleness from %s',
	async (reason) => {
		const reload = vi.fn();
		const request = vi.fn(async () => {
			if (reason === 'network') throw new Error('offline');
			return new Response(null, {
				status: reason === '503' ? 503 : 200,
				headers:
					reason === 'missing'
						? {}
						: { 'x-switchboard-asset-version': reason === 'same' ? 'old' : 'new' },
			});
		});
		vi.stubGlobal('fetch', request);
		try {
			const recovery = createStaleBundleRecovery({
				currentVersion: reason === 'unversioned' ? '' : 'old',
				pathname: () => '/me',
				reload,
				isOnline: () => reason !== 'offline',
			});
			expect(await recovery.reportChunkLoadFailure()).toBe(false);
			expect(request).toHaveBeenCalledTimes(['offline', 'unversioned'].includes(reason) ? 0 : 1);
			expect(recovery.getSnapshot()).toEqual({ stale: false, nextVersion: null });
			expect(reload).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	},
);

it.each(['dialog', 'null', 'read', 'write'])(
	'keeps manual recovery available when blocked by %s',
	async (reason) => {
		const reload = vi.fn();
		const recovery = createStaleBundleRecovery({
			currentVersion: 'old',
			reload,
			fetchVersion: async () => 'new',
			canAutoReload: () => reason !== 'dialog',
			storage:
				reason === 'null'
					? null
					: {
							getItem: () => {
								if (reason === 'read') throw new Error('blocked');
								return null;
							},
							setItem: () => {
								if (reason === 'write') throw new Error('blocked');
							},
						},
		});
		expect(await recovery.reportChunkLoadFailure()).toBe(true);
		expect(recovery.getSnapshot()).toEqual({ stale: true, nextVersion: 'new' });
		expect(reload).not.toHaveBeenCalled();
		recovery.reloadNow();
		expect(reload).toHaveBeenCalledOnce();
	},
);
