// @vitest-environment jsdom
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { until } from './island-until-test-harness';

let root: Root | null = null;

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	document.body.replaceChildren();
	root = null;
});

afterEach(async () => {
	if (root !== null) {
		const mounted = root;
		root = null;
		await React.act(async (): Promise<void> => {
			mounted.unmount();
		});
	}
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it('returns immediately without settling dynamic imports when the condition already holds', async () => {
	// Arrange
	const settleSpy = vi.spyOn(vi, 'dynamicImportSettled');

	// Act
	await until('already true', () => true);

	// Assert
	expect(settleSpy).not.toHaveBeenCalled();
});

it('resolves across chained microtasks without invoking dynamic-import settlement', async () => {
	// Arrange
	const settleSpy = vi.spyOn(vi, 'dynamicImportSettled');
	let ready = false;
	void Promise.resolve()
		.then(() => Promise.resolve())
		.then(() => Promise.resolve())
		.then(() => Promise.resolve())
		.then(() => {
			ready = true;
		});

	// Act
	await until('microtask chain completes', () => ready);

	// Assert
	expect(ready).toBe(true);
	expect(settleSpy).not.toHaveBeenCalled();
});

it('settles a cold uncached dynamic import and observes the resulting state', async () => {
	// Arrange
	vi.resetModules();
	const settleSpy = vi.spyOn(vi, 'dynamicImportSettled');
	let loaded = false;
	void import('#sign-in-core/person-link/workspace-boards-wire').then((wire) => {
		if (wire.workspaceBoardsCalls !== undefined) {
			loaded = true;
		}
	});

	// Act
	await until('cold boards wire import loaded', () => loaded, 0);

	// Assert
	expect(loaded).toBe(true);
	expect(settleSpy).toHaveBeenCalledTimes(1);
});

it('settles a chained second dynamic import triggered after the first import commits', async () => {
	// Arrange
	vi.resetModules();
	const secondImportGate = Promise.withResolvers<void>();
	const realDynamicImportSettled = vi.dynamicImportSettled.bind(vi);
	let settleCalls = 0;
	let fallbackVisibleBeforeSecondPass = false;
	const settleSpy = vi.spyOn(vi, 'dynamicImportSettled').mockImplementation(async () => {
		settleCalls += 1;
		if (settleCalls === 2) {
			fallbackVisibleBeforeSecondPass = document.getElementById('second-loading') !== null;
			secondImportGate.resolve();
		}
		return realDynamicImportSettled();
	});
	const LazySecondStep = React.lazy(async () => {
		await secondImportGate.promise;
		const secondWire = await import('#sign-in-core/person-link/organization-admin-wire');
		const names = Object.keys(secondWire.organizationAdminCalls).join(',');
		return {
			default: (): React.ReactElement => React.createElement('div', { id: 'second-ready' }, names),
		};
	});

	function ChainedImportHost(): React.ReactElement {
		const [phase, setPhase] = React.useState<'idle' | 'second'>('idle');
		return phase === 'second'
			? React.createElement(
					React.Suspense,
					{ fallback: React.createElement('div', { id: 'second-loading' }, 'loading') },
					React.createElement(LazySecondStep),
				)
			: React.createElement(
					'button',
					{
						id: 'start-chain',
						type: 'button',
						onClick: (): void => {
							void import('#sign-in-core/person-link/person-machine-wire').then((firstWire) => {
								if (firstWire.personMachineCalls !== undefined) {
									setPhase('second');
								}
							});
						},
					},
					'Start',
				);
	}

	const container = document.createElement('div');
	document.body.append(container);
	root = createRoot(container);
	await React.act(async (): Promise<void> => {
		root?.render(React.createElement(ChainedImportHost));
	});

	// Act
	try {
		flushSync(() => {
			document.getElementById('start-chain')?.click();
		});
		await until(
			'chained lazy import rendered',
			() => document.getElementById('second-ready') !== null,
			0,
		);
	} finally {
		secondImportGate.resolve();
	}

	// Assert
	expect(fallbackVisibleBeforeSecondPass).toBe(true);
	expect(document.getElementById('second-ready')?.textContent).toContain(
		'listOrganizationWorkspaces',
	);
	expect(settleSpy).toHaveBeenCalledTimes(2);
});

it.each([
	[
		'bare fake timers',
		() => vi.useFakeTimers(),
		async (): Promise<boolean> =>
			(await import('#sign-in-core/person-link/person-approval-wire')).personApprovalCalls !==
			undefined,
	],
	[
		'setTimeout/clearTimeout fake timers',
		() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }),
		async (): Promise<boolean> =>
			(await import('#sign-in-core/person-link/mcp-tool-approval-wire')).mcpToolApprovalCodec !==
			undefined,
	],
] as const)(
	'settles a cold dynamic import and still rejects a false condition under %s',
	async (_label, enableFakeTimers, loadModule) => {
		// Arrange
		vi.resetModules();
		const settleSpy = vi.spyOn(vi, 'dynamicImportSettled');
		enableFakeTimers();
		try {
			let loaded = false;
			void loadModule().then((ok) => {
				loaded = ok;
			});

			// Act & Assert (positive under fake timers)
			await until('cold import under fake timers', () => loaded, 0);
			expect(loaded).toBe(true);
			expect(settleSpy).toHaveBeenCalledTimes(1);

			// Act & Assert (negative under fake timers)
			await expect(until('never under fake timers', () => false, 3)).rejects.toThrow(
				/^Never happened: never under fake timers$/u,
			);
		} finally {
			vi.useRealTimers();
		}
	},
);

it('rejects with the exact Never happened error when the condition stays false', async () => {
	// Arrange
	const settleSpy = vi.spyOn(vi, 'dynamicImportSettled');

	// Act & Assert
	await expect(until('missing signal', () => false, 3)).rejects.toThrow(
		/^Never happened: missing signal$/u,
	);
	expect(settleSpy).toHaveBeenCalledTimes(2);
});
