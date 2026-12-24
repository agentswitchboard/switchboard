// @vitest-environment jsdom
import { notifyManager, defaultScheduler } from '@tanstack/react-query';
import { act, createElement, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { it, expect, afterEach, vi } from 'vitest';

import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import {
	AgentLocationProvider,
	useCurrentAgentLocation,
	type PublishedAgentLocation,
} from './agent-surface/use-agent-location';
import { usePublishedValue } from './island-subscriptions';
import { SignedInAppShell } from './live-switchboard-shell';
import { clearInMemoryHandoffKeyPinsForTests } from './machine-handoff-key-pin';
import { renderMachinesIsland } from './machines-island';
import {
	scriptedCentral as scriptLink,
	organizationId,
	firstOperationId,
	workspaceEntry,
	element,
	type ScriptedCentral,
} from './organization-admin-test-harness';
import {
	createPersonLinkStore,
	PersonLinkStoreProvider,
	type PersonLinkStore,
} from './person-link-store';
import { signedInAppStateSchema } from './sign-in-island-state';

const chunk = vi.hoisted(() => Promise.withResolvers<void>());
vi.mock('./machines-topology-chunk', async () => {
	await chunk.promise;
	return { default: () => createElement('div', null, 'Loaded topology') };
});

function scriptedCentral(options: Parameters<typeof scriptLink>[0]): ScriptedCentral {
	return scriptLink({
		...options,
		reply: (request) =>
			request.call === 'listMachineHarnessSnapshots'
				? { kind: 'answer', body: { result: 'page', snapshots: [], next: null } }
				: options.reply(request),
	});
}
const machineId = '019a3dce-2000-7000-8000-0000000000bb';
const workspaceId = '019a3dce-2000-7000-8000-0000000000cc';
const machine = {
	machineId,
	enrollmentId: firstOperationId,
	enrollmentGeneration: 1,
	label: 'Studio',
	state: 'active',
	presence: { kind: 'unknown' },
	allowedWorkspaces: [],
	createdAtMillis: 1,
	updatedAtMillis: 2,
};
const other = {
	...machine,
	label: 'Laptop',
	machineId: '019a3dce-2000-7000-8000-0000000000dd',
	enrollmentId: '019a3dce-2000-7000-8000-0000000000ee',
};
const catalog = { workspaces: [workspaceEntry(workspaceId, 'Design')], next: null };
const first = { machines: [machine], next: machineId };
const second = { machines: [{ ...machine, label: 'Duplicate' }, other], next: null };

let readLocation: () => PublishedAgentLocation | null = () => null;
function captureLocation(read: () => PublishedAgentLocation | null): void {
	readLocation = read;
}
function MachineLocationReader(): null {
	usePublishedValue(useCurrentAgentLocation(), captureLocation);
	return null;
}
let root: Root | undefined;
const stores: PersonLinkStore[] = [];
afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	for (const store of stores.splice(0)) store.close();
	clearInMemoryHandoffKeyPinsForTests();
	window.localStorage.removeItem(
		`switchboard.handoff-key-pin.v1:${organizationId}:${machineId}:${firstOperationId}`,
	);
	notifyManager.setScheduler(defaultScheduler);
	vi.useRealTimers();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
	history.replaceState(null, '', '/');
});

async function mount(
	central: ScriptedCentral,
	id = organizationId,
	role: 'owner' | 'member' = 'owner',
): Promise<void> {
	notifyManager.setScheduler(queueMicrotask);
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const activeOrganization = {
		organizationId: id,
		organizationName: 'Studio organization',
		role,
	};
	const state = signedInAppStateSchema.parse({
		kind: 'signed-in-app',
		centralWebSocketOrigin: null,
		navigation: {
			activeOrganization,
			choices: [activeOrganization],
			destinations: ['/machines'],
			showOrganizationAdmin: true,
			page: '/machines',
		},
	});
	const store = createPersonLinkStore({ organizationId: id, ports: central.ports });
	stores.push(store);
	root ??= createRoot(document.body.appendChild(document.createElement('div')));
	await act(async () =>
		root?.render(
			createElement(
				PersonLinkStoreProvider,
				{ value: store },
				createElement(
					AgentLocationProvider,
					null,
					createElement(
						Suspense,
						{ fallback: 'Loading route' },
						createElement(
							SignedInAppShell,
							{ navigation: state.navigation },
							renderMachinesIsland(state),
							createElement(MachineLocationReader),
						),
					),
				),
			),
		),
	);
	await act(async () => {
		await vi.dynamicImportSettled();
	});
}

async function click(text: string): Promise<void> {
	const button = Array.from(document.querySelectorAll('button')).find(
		(item) => item.textContent === text,
	);
	if (!button) throw new Error('Missing ' + text);
	await act(async () => button.click());
}

it('drops the old cursor page while Refresh is outstanding and keeps Load more locked', async () => {
	const oldPage = Promise.withResolvers<void>();
	const refresh = Promise.withResolvers<void>();
	let reads = 0;
	const central = scriptedCentral({
		reply: ({ call, body }) => {
			if (call === 'listOrganizationWorkspaces') return { kind: 'answer', body: catalog };
			reads++;
			return {
				kind: 'answer',
				body: body['after']
					? second
					: reads === 1
						? first
						: { machines: [{ ...machine, label: 'Refreshed' }], next: null },
			};
		},
		holdReply: ({ call, body }) =>
			call !== 'listOrganizationMachines'
				? undefined
				: body['after']
					? oldPage.promise
					: reads === 3
						? refresh.promise
						: undefined,
	});
	await mount(central);
	await click('Load more');
	expect(reads).toBe(2);
	const refreshButton = element(
		'[data-sb-top-bar="desktop"] button:has(.lucide-refresh-cw)',
		HTMLButtonElement,
	);
	expect(refreshButton.disabled).toBe(false);
	expect(refreshButton.hasAttribute('aria-busy')).toBe(false);
	expect(refreshButton.querySelector('.animate-spin')).toBeNull();
	await click('Refresh');
	expect(refreshButton.disabled).toBe(true);
	expect(refreshButton.getAttribute('aria-busy')).toBe('true');
	expect(refreshButton.querySelector('.animate-spin')).not.toBeNull();
	await act(async () => oldPage.resolve());
	expect(reads).toBe(3);
	expect(document.body.textContent).not.toContain('Laptop');
	expect(element('button[aria-label="Loading…"]', HTMLButtonElement).disabled).toBe(true);
	await act(async () => refresh.resolve());
	expect(document.body.textContent).toContain('Refreshed');
	expect(document.body.textContent).not.toContain('Laptop');
	expect(document.querySelector('button[aria-label="Load more"]')).toBeNull();
});

it('fetches a fresh second page even if Refresh returns the same cursor', async () => {
	const held = Promise.withResolvers<void>();
	let pages = 0;
	const central = scriptedCentral({
		reply: ({ call, body }) => {
			if (call === 'listOrganizationWorkspaces') return { kind: 'answer', body: catalog };
			if (!body['after']) return { kind: 'answer', body: first };
			pages++;
			return {
				kind: 'answer',
				body: { machines: [{ ...other, label: pages === 1 ? 'Previous' : 'Current' }], next: null },
			};
		},
		holdReply: ({ body }) => (body['after'] ? held.promise : undefined),
	});
	await mount(central);
	await click('Load more');
	await click('Refresh');
	await act(async () => held.resolve());
	await click('Load more');
	expect(document.body.textContent).toContain('Current');
	expect(document.body.textContent).not.toContain('Previous');
	expect(pages).toBe(2);
});

it('retires pending pages when the organization changes', async () => {
	const pending = Promise.withResolvers<void>();
	const central = scriptedCentral({
		reply: ({ call, body }) => ({
			kind: 'answer',
			body: call === 'listOrganizationWorkspaces' ? catalog : body['after'] ? second : first,
		}),
		holdReply: ({ body }) => (body['after'] ? pending.promise : undefined),
	});
	await mount(central);
	await click('Load more');
	expect(central.sent.at(-1)?.body['after']).toBe(machineId);
	const next = scriptedCentral({
		reply: ({ call }) => ({
			kind: 'answer',
			body:
				call === 'listOrganizationWorkspaces'
					? catalog
					: { machines: [{ ...machine, label: 'Next office' }], next: null },
		}),
	});
	const nextId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000ff');
	await mount(
		{
			...next,
			ports: { ...next.ports, openPersonLink: () => next.ports.openPersonLink(organizationId) },
		},
		nextId,
	);
	await act(async () => pending.resolve());
	expect(document.body.textContent).toContain('Next office');
	expect(document.body.textContent).not.toContain('Laptop');
});

it('locks both refresh controls without spinning during an allowance update', async () => {
	const pending = Promise.withResolvers<void>();
	const central = scriptedCentral({
		reply: ({ call }) => ({
			kind: 'answer',
			body:
				call === 'listOrganizationMachines'
					? first
					: call === 'setMachineWorkspaceAllowance'
						? { result: 'applied', allowance: { workspaceId, state: 'active', updatedAtMillis: 3 } }
						: catalog,
		}),
		holdReply: ({ call }) =>
			call === 'setMachineWorkspaceAllowance' ? pending.promise : undefined,
	});
	await mount(central);
	await act(async () =>
		element('[aria-label="Studio"] button[aria-label="Design"]', HTMLButtonElement).click(),
	);
	const controls = Array.from(
		document.querySelectorAll<HTMLButtonElement>('[data-sb-top-bar] button'),
	).filter((button) => button.textContent === 'Refresh');
	expect(controls).toHaveLength(2);
	for (const button of controls) {
		expect(button.disabled).toBe(true);
		expect(button.hasAttribute('aria-busy')).toBe(false);
	}
	await act(async () => pending.resolve());
	for (const button of controls) expect(button.disabled).toBe(false);
});

it('deduplicates enrollments and reconciles a toggle and revoke without losing the next page', async () => {
	const central = scriptedCentral({
		reply: ({ call, body }) => {
			switch (call) {
				case 'listOrganizationMachines':
					return { kind: 'answer', body: body['after'] ? second : first };
				case 'setMachineWorkspaceAllowance':
					return {
						kind: 'answer',
						body: {
							result: 'applied',
							allowance: { workspaceId, state: 'active', updatedAtMillis: 3 },
						},
					};
				case 'revokeOrganizationMachineEnrollment':
					return { kind: 'answer', body: { result: 'alreadyEnded' } };
				default:
					return { kind: 'answer', body: catalog };
			}
		},
	});
	await mount(central);
	await click('Load more');
	expect(document.querySelectorAll('[data-machine-row]')).toHaveLength(2);
	expect(document.body.textContent).not.toContain('Duplicate');
	const toggle = element('[aria-label="Studio"] button[aria-label="Design"]', HTMLButtonElement);
	await act(async () => toggle.click());
	expect(central.sent.at(-1)?.body).toMatchObject({ machineId, workspaceId, state: 'active' });
	expect(toggle.getAttribute('aria-pressed')).toBe('true');
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	const revoke = element('[aria-label="Studio"] [data-sb-confirm-phase]', HTMLButtonElement);
	await act(async () => revoke.click());
	await act(async () => revoke.click());
	await act(async () => {
		revoke.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		revoke.click();
	});
	expect(revoke.dataset.sbConfirmPhase).toBe('arming');
	expect(revoke.hasAttribute('aria-busy')).toBe(false);
	expect(document.querySelector('[role="alertdialog"]')).toBeNull();
	expect(central.sent.some((sent) => sent.call === 'revokeOrganizationMachineEnrollment')).toBe(
		false,
	);
	await act(async () => {
		vi.advanceTimersByTime(180);
	});
	await click('Confirm revoke');
	await act(async () => {
		vi.advanceTimersByTime(150);
	});
	await click('Revoke machine');
	expect(central.sent.at(-1)?.body['enrollmentId']).toBe(firstOperationId);
	expect(document.body.textContent).toContain('Machine enrollment revoked.');
	expect(document.body.textContent).toContain('Laptop');
	expect(document.body.textContent).toContain('Revoked (1)');
	expect(central.sent.filter(({ call }) => call === 'listOrganizationMachines')).toHaveLength(2);
});

it('keeps List on screen and signals the pending transition until the Map module resolves', async () => {
	history.replaceState(null, '', '/machines?view=bad&keep=yes');
	const central = scriptedCentral({
		reply: ({ call }) => ({
			kind: 'answer',
			body: call === 'listOrganizationMachines' ? first : catalog,
		}),
	});
	await mount(central);
	await click('Map');
	expect(document.body.textContent).toContain('Loading map…');
	expect(document.querySelector('[aria-busy="true"] [data-machine-row]')).not.toBeNull();
	expect(location.search).toContain('view=map');
	await act(async () => chunk.resolve());
	expect(document.body.textContent).toContain('Loaded topology');
	expect(document.body.textContent).not.toContain('Loading map…');
	await click('List');
	expect(location.search).toBe('?keep=yes');
});

it('publishes active machine ids only and reveals a selected machine from the map', async () => {
	const central = scriptedCentral({
		reply: ({ call }) => ({
			kind: 'answer',
			body:
				call === 'listOrganizationMachines'
					? {
							machines: [
								machine,
								other,
								{
									...other,
									machineId: workspaceId,
									enrollmentId: organizationId,
									state: 'revoked',
									label: 'Retired',
								},
							],
							next: null,
						}
					: catalog,
		}),
	});
	await mount(central);
	expect(readLocation()).toMatchObject({
		page: 'machines',
		selection: null,
		listFilter: { filterId: 'machines-view', label: 'list' },
		availableCardKinds: ['createWorkspace'],
	});
	expect(readLocation()?.visibleItems).toEqual([
		{ itemKind: 'machine', itemId: machineId, title: 'Studio' },
		{ itemKind: 'machine', itemId: other.machineId, title: 'Laptop' },
	]);
	await act(async () => {
		chunk.resolve();
		readLocation()?.onViewAction?.({ kind: 'set-filter', filterId: 'machines-view', value: 'map' });
	});
	expect(document.body.textContent).toContain('Loaded topology');
	expect(readLocation()?.listFilter?.label).toBe('map');
	await act(async () =>
		readLocation()?.onViewAction?.({
			kind: 'select-item',
			itemKind: 'machine',
			itemId: other.machineId,
		}),
	);
	expect(readLocation()?.listFilter?.label).toBe('list');
	expect(document.querySelectorAll('[data-machine-row]')).toHaveLength(1);
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Laptop');
	await act(async () =>
		readLocation()?.onViewAction?.({ kind: 'open-detail', itemKind: 'machine', itemId: machineId }),
	);
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
});

it('starts both queries before the first reply, preserves socket order and tolerates a refused catalog', async () => {
	const gate = Promise.withResolvers<void>();
	const central = scriptedCentral({
		repliesHeld: gate.promise,
		reply: ({ call }) =>
			call === 'listOrganizationMachines'
				? { kind: 'answer', body: first }
				: { kind: 'refuse', reason: { kind: 'notPermitted' } },
	});
	await mount(central);
	const inFlight = stores
		.at(-1)
		?.queryClient.getQueryCache()
		.findAll({ fetchStatus: 'fetching' })
		.map((query) => query.queryKey[3]);
	const beforeReply = central.sent.map((sent) => sent.call);
	await act(async () => gate.resolve());
	expect(inFlight).toEqual(
		expect.arrayContaining(['listOrganizationMachines', 'listOrganizationWorkspaces']),
	);
	expect(beforeReply).toEqual(['listOrganizationMachines']);
	expect(central.sent.map((sent) => sent.call)).toEqual([
		'listOrganizationMachines',
		'listOrganizationWorkspaces',
		'listMachineHarnessSnapshots',
	]);
	expect(document.body.textContent).toContain('No harnesses configured on this Mac yet.');
	expect(document.body.textContent).toContain('Onboard harness');
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Enrollment gen 1');
	expect(document.querySelector('[data-machine-badges]')?.textContent).not.toContain('gen 1');
});

it('keeps loaded machine rows and shows the failure when Load more returns a central fault', async () => {
	const central = scriptedCentral({
		reply: ({ call, body }) => {
			if (call === 'listOrganizationWorkspaces') return { kind: 'answer', body: catalog };
			if (body['after']) return { kind: 'refuse', reason: { kind: 'centralFault' } };
			return { kind: 'answer', body: first };
		},
	});
	await mount(central);
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
	expect(element('button[aria-label="Load more"]', HTMLButtonElement).disabled).toBe(false);

	await click('Load more');

	expect(
		central.sent
			.filter(({ call }) => call === 'listOrganizationMachines')
			.map(({ body }) => body['after']),
	).toEqual([undefined, machineId]);
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
	expect(document.querySelector('[role="alert"]')?.textContent).toContain(
		'Machines could not be loaded right now. Try again.',
	);
});

it('hides machine rows when Refresh fails after a successful read', async () => {
	let failedCall: 'listOrganizationMachines' | 'listOrganizationWorkspaces' | undefined;
	const central = scriptedCentral({
		reply: ({ call }) => {
			if (call === failedCall) return { kind: 'refuse', reason: { kind: 'centralFault' } };
			return { kind: 'answer', body: call === 'listOrganizationWorkspaces' ? catalog : first };
		},
	});
	await mount(central);
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
	expect(document.querySelector('button[aria-label="Design"]')).not.toBeNull();

	failedCall = 'listOrganizationMachines';
	await click('Refresh');

	expect(document.body.textContent).toContain('Machines could not be loaded right now. Try again.');
	expect(document.querySelector('[data-machine-row]')).toBeNull();
	expect(readLocation()?.visibleItems).toEqual([]);
	expect(central.sent.filter((sent) => sent.call === 'listOrganizationMachines')).toHaveLength(2);

	failedCall = 'listOrganizationWorkspaces';
	await click('Retry');
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
	expect(document.querySelector('button[aria-label="Design"]')).toBeNull();
});

it.each([{ kind: 'notPermitted' }, { kind: 'authorityLapsed', cause: 'expired' }] as const)(
	'removes previously visible machine rows after a $kind refresh',
	async (reason) => {
		let permitted = true;
		const central = scriptedCentral({
			reply: ({ call }) =>
				call === 'listOrganizationWorkspaces'
					? { kind: 'answer', body: catalog }
					: permitted
						? { kind: 'answer', body: first }
						: { kind: 'refuse', reason },
		});
		await mount(central);
		expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
		permitted = false;
		await click('Refresh');
		expect(document.querySelector('[data-machine-row]')).toBeNull();
		expect(readLocation()?.visibleItems).toEqual([]);
		expect(central.sent.filter((sent) => sent.call === 'listOrganizationMachines')).toHaveLength(2);
	},
);

function harnessSnapshot(keyByte = 'A'): unknown {
	return {
		machineId,
		enrollmentId: firstOperationId,
		routerRunId: organizationId,
		scopeKey: 'personal:' + organizationId,
		harness: 'codex',
		snapshotRevision: '1',
		observedAtMs: 1,
		handoffKey: {
			kid: 'mldsa65-sha512-' + keyByte.toLowerCase().repeat(32),
			enrollmentId: firstOperationId,
			mlDsa65PublicKeyB64: btoa(keyByte.repeat(1952)),
		},
		profiles: [],
		exhaustion: {
			exhaustionEpisodeStateTag: 'available',
			earliestResetAtMs: null,
			timeUntilEarliestResetMs: null,
			usableCount: 0,
			blockedCount: 0,
			blockedWithCreditsCount: 0,
			reasons: [],
		},
	};
}
it.each(['owner', 'member'] as const)(
	'loads onboarding on demand for an organization %s, polls and cancels without another status read',
	async (role): Promise<void> => {
		const ceremonyId = firstOperationId;
		const central = scriptLink({
			reply: ({ call, body }) => {
				if (call === 'listOrganizationWorkspaces') return { kind: 'answer', body: catalog };
				if (call === 'listOrganizationMachines') return { kind: 'answer', body: first };
				if (call === 'listMachineHarnessSnapshots')
					return {
						kind: 'answer',
						body: { result: 'page', next: null, snapshots: [harnessSnapshot()] },
					};
				const ready = body.operation === 'readStatus';
				return {
					kind: 'answer',
					body: {
						result: 'status',
						ceremonyId,
						state: ready
							? 'challengeReady'
							: body.operation === 'cancel'
								? 'cancelled'
								: 'pendingChallenge',
						challenge: ready ? { kind: 'localCliInstruction', commandHint: 'example login' } : null,
						expiresAtMs: 4_000_000_000_000,
						lastErrorCode: null,
					},
				};
			},
		});
		await mount(central, organizationId, role);
		if (role === 'member')
			expect(
				element('[data-machine-row] [data-sb-confirm-phase]', HTMLButtonElement).disabled,
			).toBe(true);
		expect(document.querySelector('[role="dialog"]')).toBeNull();
		await click('Onboard harness');
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const field = element('input[name="label"]', HTMLInputElement);
		field.value = 'Build';
		element('select[name="method"]', HTMLSelectElement).value = 'cloudVaultLease';
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		await click('Start onboarding');
		expect(central.sent.at(-1)?.body).toEqual({
			operation: 'begin',
			operationId: expect.any(String),
			machineId,
			harness: 'codex',
			method: 'cloudVaultLease',
			profileLabel: 'Build',
			targetProfileId: null,
			expiresInSeconds: 300,
		});
		await act(async () => vi.advanceTimersByTimeAsync(500).then(() => undefined));
		expect(document.body.textContent).toContain('example login');
		expect(central.sent.at(-1)?.body).toEqual({ operation: 'readStatus', ceremonyId });
		await click('Cancel');
		await act(async () => vi.advanceTimersByTimeAsync(2000).then(() => undefined));
		expect(central.sent.at(-1)?.body).toEqual({
			operation: 'cancel',
			operationId: expect.any(String),
			ceremonyId,
		});
		expect(central.sent.filter((request) => request.call === 'machineOnboarding')).toHaveLength(3);
	},
);

it('keeps a loaded drawer across a transient snapshot error and blocks the replacement key on refresh', async (): Promise<void> => {
	let response: 'A' | 'B' | 'offline' = 'A';
	const central = scriptLink({
		reply: ({ call }) => {
			if (call === 'listOrganizationMachines') return { kind: 'answer', body: first };
			if (call === 'listOrganizationWorkspaces') return { kind: 'answer', body: catalog };
			if (call !== 'listMachineHarnessSnapshots') throw new Error('Unexpected frame');
			if (response === 'offline') return { kind: 'refuse', reason: { kind: 'centralFault' } };
			return {
				kind: 'answer',
				body: { result: 'page', snapshots: [harnessSnapshot(response)], next: null },
			};
		},
	});
	await mount(central);
	await click('Onboard harness');
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	const label = element('input[name="label"]', HTMLInputElement);
	label.value = 'Keep this draft';
	const client = stores.at(-1)?.queryClient;
	if (!client) throw new Error('Missing query client');
	const refetch = async (): Promise<void> => {
		await act(async () => {
			await client.refetchQueries({
				predicate: (query) => query.queryKey[3] === 'listMachineHarnessSnapshots',
			});
		});
	};
	response = 'offline';
	await refetch();
	expect(document.body.textContent).toContain('Harness refresh failed');
	expect(element('input[name="label"]', HTMLInputElement)).toBe(label);
	expect(label.value).toBe('Keep this draft');
	response = 'B';
	await refetch();
	const alert = element('[data-handoff-key-changed]', HTMLElement);
	expect(alert.textContent).toContain('mldsa65-sha512-' + 'a'.repeat(32));
	expect(alert.textContent).toContain('mldsa65-sha512-' + 'b'.repeat(32));
	expect(document.querySelector('[role="dialog"] input')).toBeNull();
	expect(central.sent.filter((request) => request.call === 'machineOnboarding')).toHaveLength(0);
});

it('blocks onboarding without a registered Mac signing key before begin', async (): Promise<void> => {
	const central = scriptedCentral({
		reply: ({ call }) => ({
			kind: 'answer',
			body: call === 'listOrganizationMachines' ? first : catalog,
		}),
	});
	await mount(central);
	await click('Onboard harness');
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	expect(document.body.textContent).toContain(
		'No verified signing key is registered for this Mac yet.',
	);
	expect(document.querySelector('[role="dialog"] form')).toBeNull();
	expect(central.sent.filter((request) => request.call === 'machineOnboarding')).toHaveLength(0);
});
