// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

import { createStaleBundleRecovery } from './stale-bundle-recovery';

it.each([
	['v1', 'v2'],
	['v2', 'v1'],
])(
	'shares probes and requires an explicit reload from %s to %s',
	async (currentVersion, nextVersion) => {
		const reload = vi.fn();
		const fetchVersion = vi.fn(async () => nextVersion);
		const recovery = createStaleBundleRecovery({ currentVersion, fetchVersion, reload });
		const notify = vi.fn();
		recovery.subscribe(notify);
		expect(recovery.isStaleVersion(nextVersion)).toBe(true);
		expect(recovery.getSnapshot().stale).toBe(false);
		expect(notify).not.toHaveBeenCalled();
		const first = recovery.reportChunkLoadFailure();
		expect(recovery.reportChunkLoadFailure()).toBe(first);
		expect(await first).toBe(true);
		expect(await recovery.reportChunkLoadFailure()).toBe(true);
		expect(fetchVersion).toHaveBeenCalledOnce();
		expect(notify).toHaveBeenCalledOnce();
		expect(recovery.getSnapshot()).toEqual({ stale: true, nextVersion });
		expect(reload).not.toHaveBeenCalled();
		recovery.reloadNow();
		expect(reload).toHaveBeenCalledOnce();
	},
);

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

it.each([200, 403, 500])(
	'trusts a version on refusal but ignores server errors (%i)',
	async (status) => {
		vi.stubGlobal(
			'fetch',
			async () => new Response(null, { status, headers: { 'x-switchboard-asset-version': 'new' } }),
		);
		try {
			const recovery = createStaleBundleRecovery({
				currentVersion: 'old',
				reload: vi.fn(),
			});
			expect(await recovery.reportChunkLoadFailure()).toBe(status !== 500);
		} finally {
			vi.unstubAllGlobals();
		}
	},
);
