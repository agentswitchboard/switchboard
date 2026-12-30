// @vitest-environment jsdom
import type { MachinesTopologyMapProps } from '@agent-collaboration/switchboard-auth-ui/machines-topology';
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
import { SignedInAppShell, signedInPersonLink } from './live-switchboard-shell';
import * as directoryQueries from './machine-directory-queries';
import { renderMachinesIsland } from './machines-island';
import {
	scriptedCentral,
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
	return {
		default: ({ onSelectMachine }: MachinesTopologyMapProps) =>
			createElement(
				'div',
				null,
				'Loaded topology',
				createElement(
					'button',
					{ type: 'button', onClick: () => onSelectMachine?.(other.enrollmentId) },
					'Map: Laptop',
				),
			),
	};
});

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
	notifyManager.setScheduler(defaultScheduler);
	vi.useRealTimers();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
	history.replaceState(null, '', '/');
});

async function mount(
	central: ScriptedCentral,
	id = organizationId,
	onCaughtError?: (error: unknown) => void,
): Promise<void> {
	notifyManager.setScheduler(queueMicrotask);
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const activeOrganization = {
		organizationId: id,
		organizationName: 'Studio organization',
		role: 'owner',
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
	root ??= createRoot(
		document.body.appendChild(document.createElement('div')),
		onCaughtError ? { onCaughtError } : {},
	);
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

async function confirmStudioAccess(): Promise<void> {
	const action = element(
		'[aria-label="Studio"] [data-machine-workspace-row][aria-label="Design"] button',
		HTMLButtonElement,
	);
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	await act(async () => action.click());
	await act(async () => action.click());
	expect(action.dataset.sbConfirmPhase).toBe('arming');
	await act(async () => {
		vi.advanceTimersByTime(180);
	});
	expect(action.textContent).toContain('Confirm grant');
	vi.useRealTimers();
	await act(async () => action.click());
}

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
	await confirmStudioAccess();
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
	await confirmStudioAccess();
	expect(central.sent.at(-1)?.body).toMatchObject({ machineId, workspaceId, state: 'active' });
	expect(
		element('[aria-label="Studio"] [data-machine-workspace-row]', HTMLElement).textContent,
	).toContain('Granted');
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

it('publishes active enrollments only and reveals a selected machine from the map', async () => {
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
		{ itemKind: 'machine', itemId: machine.enrollmentId, title: 'Studio' },
		{ itemKind: 'machine', itemId: other.enrollmentId, title: 'Laptop' },
	]);
	await act(async () => {
		chunk.resolve();
		readLocation()?.onViewAction?.({ kind: 'set-filter', filterId: 'machines-view', value: 'map' });
	});
	expect(document.body.textContent).toContain('Loaded topology');
	expect(readLocation()?.listFilter?.label).toBe('map');
	expect(readLocation()?.selection).toBeNull();
	await click('Map: Laptop');
	expect(readLocation()?.listFilter?.label).toBe('map');
	expect(readLocation()?.selection).toEqual({
		itemKind: 'machine',
		itemId: other.enrollmentId,
		title: 'Laptop',
	});
	await act(async () =>
		readLocation()?.onViewAction?.({
			kind: 'select-item',
			itemKind: 'machine',
			itemId: other.enrollmentId,
		}),
	);
	expect(readLocation()?.listFilter?.label).toBe('list');
	expect(readLocation()?.selection).toEqual({
		itemKind: 'machine',
		itemId: other.enrollmentId,
		title: 'Laptop',
	});
	expect(document.querySelectorAll('[data-machine-row]')).toHaveLength(1);
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Laptop');
	await act(async () =>
		readLocation()?.onViewAction?.({
			kind: 'open-detail',
			itemKind: 'machine',
			itemId: machine.enrollmentId,
		}),
	);
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
});

it('searches active and revoked machines by name or workspace and shows the chosen one under a chip', async () => {
	const retired = {
		...other,
		machineId: workspaceId,
		enrollmentId: organizationId,
		state: 'revoked',
		label: 'Retired',
	} as const;
	const studio = {
		...machine,
		allowedWorkspaces: [
			{ workspaceId, workspaceName: 'Design lab', state: 'active', updatedAtMillis: 2 },
		],
	};
	const central = scriptedCentral({
		reply: ({ call }) => ({
			kind: 'answer',
			body:
				call === 'listOrganizationMachines'
					? { machines: [studio, other, retired], next: machineId }
					: catalog,
		}),
	});
	await mount(central);
	const search = readLocation()?.localSearch;
	expect(search?.scopeLabel).toBe('3 machines loaded');
	expect(search?.loadMore?.label).toBe('Load more');
	expect(search?.items.map((item) => item.label)).toEqual(['Studio', 'Laptop', 'Retired']);
	expect(search?.items[0]).toMatchObject({ detail: 'Design lab' });
	expect(search?.items[0]?.searchText).toContain('Design lab');

	// A revoked machine is on no Active tab, so choosing it also moves to the tab that holds it.
	await act(async () => search?.onSelectItem('machine', retired.enrollmentId));
	const chip = document.querySelector('[data-machines-focus-chip]');
	expect(chip?.textContent).toBe('Filtered: Retired');
	expect(document.querySelectorAll('[data-machine-row]')).toHaveLength(1);
	expect(document.querySelector('[role="tab"][aria-selected="true"][id]')).not.toBeNull();
	expect(
		Array.from(document.querySelectorAll('[aria-label="Machine state"] [role="tab"]')).find(
			(tab) => tab.getAttribute('aria-selected') === 'true',
		)?.textContent,
	).toContain('Revoked');
	expect(readLocation()?.selection?.itemId).toBe(retired.enrollmentId);
	await act(async () => chip?.querySelector('button')?.click());
	expect(document.querySelector('[data-machines-focus-chip]')).toBeNull();
	expect(readLocation()?.selection).toBeNull();
});

it('sends both reads before the first reply and tolerates a refused catalog', async () => {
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
	expect(beforeReply.toSorted()).toEqual([
		'listOrganizationMachines',
		'listOrganizationWorkspaces',
	]);
	expect(central.sent.map((sent) => sent.call)).toEqual(beforeReply);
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

it.each(['listOrganizationMachines', 'listOrganizationWorkspaces'] as const)(
	'keeps a failed Refresh of %s unavailable across background faults until a successful read',
	async (resource) => {
		let failing = false;
		const central = scriptedCentral({
			reply: ({ call }) => {
				if (failing && call === resource)
					return { kind: 'refuse', reason: { kind: 'centralFault' } };
				return { kind: 'answer', body: call === 'listOrganizationMachines' ? first : catalog };
			},
		});
		await mount(central);
		const store = stores.at(-1);
		if (!store) throw new Error('Missing machine store');
		const background = async (): Promise<void> =>
			act(async () => {
				await store.queryClient.invalidateQueries(
					{ predicate: ({ queryKey }) => queryKey[3] === resource },
					{ cancelRefetch: false },
				);
			});
		const reads = (): number => central.sent.filter(({ call }) => call === resource).length;
		const rowSelector = '[data-machine-row]';
		const toggleSelector = '[data-machine-workspace-row][aria-label="Design"] button';
		function expectUnavailable(): void {
			if (resource === 'listOrganizationMachines') {
				expect(document.querySelector(rowSelector)).toBeNull();
				expect(readLocation()?.visibleItems).toEqual([]);
				expect(document.body.textContent).toContain('Machines could not be loaded');
			} else {
				expect(document.querySelector(rowSelector)?.textContent).toContain('Studio');
				expect(document.querySelector(toggleSelector)).toBeNull();
			}
		}

		expect(document.querySelector(rowSelector)?.textContent).toContain('Studio');
		expect(document.querySelector(toggleSelector)).not.toBeNull();
		failing = true;
		await click('Refresh');
		expect(reads()).toBe(2);
		expectUnavailable();

		await background();
		expect(reads()).toBe(3);
		expectUnavailable();
		await background();
		expect(reads()).toBe(4);
		expectUnavailable();

		failing = false;
		await background();
		expect(reads()).toBe(5);
		expect(document.querySelector(rowSelector)?.textContent).toContain('Studio');
		expect(document.querySelector(toggleSelector)).not.toBeNull();
		expect(document.body.textContent).not.toContain('Machines could not be loaded');
	},
);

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
	expect(
		document.querySelector('[data-machine-workspace-row][aria-label="Design"] button'),
	).not.toBeNull();

	failedCall = 'listOrganizationMachines';
	await click('Refresh');

	expect(document.body.textContent).toContain('Machines could not be loaded right now. Try again.');
	expect(document.querySelector('[data-machine-row]')).toBeNull();
	expect(readLocation()?.visibleItems).toEqual([]);
	expect(central.sent.filter((sent) => sent.call === 'listOrganizationMachines')).toHaveLength(2);

	failedCall = 'listOrganizationWorkspaces';
	await click('Retry');
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
	expect(
		document.querySelector('[data-machine-workspace-row][aria-label="Design"] button'),
	).toBeNull();
});

it.each([{ kind: 'notPermitted' }, { kind: 'authorityLapsed', cause: 'expired' }] as const)(
	'removes previously visible machine rows after a $kind refresh',
	async (reason) => {
		let permitted = true;
		const central = scriptedCentral({
			reply: ({ call, link }) => {
				// Bound a regression that would otherwise remount the catalog and redial indefinitely.
				if (link > 1) return { kind: 'close' };
				return call === 'listOrganizationWorkspaces'
					? { kind: 'answer', body: catalog }
					: permitted
						? { kind: 'answer', body: first }
						: { kind: 'refuse', reason };
			},
		});
		await mount(central);
		expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
		permitted = false;
		await click('Refresh');
		expect(central.linksOpened()).toBe(1);
		expect(document.querySelector('[data-machine-row]')).toBeNull();
		expect(readLocation()?.visibleItems).toEqual([]);
		expect(central.sent.filter((sent) => sent.call === 'listOrganizationMachines')).toHaveLength(2);
	},
);

it('keeps the open Revoke dialog through a background fault and removes rows on permission loss', async () => {
	let failure: 'centralFault' | 'notPermitted' | undefined;
	const central = scriptedCentral({
		reply: ({ call }) => {
			if (call === 'listOrganizationWorkspaces') return { kind: 'answer', body: catalog };
			return failure
				? { kind: 'refuse', reason: { kind: failure } }
				: { kind: 'answer', body: first };
		},
	});
	await mount(central);
	const store = stores.at(-1);
	if (!store) throw new Error('Missing machine store');
	const refresh = async (): Promise<void> =>
		act(async () => {
			await store.queryClient.invalidateQueries(
				{
					queryKey: [
						'central',
						store.getSnapshot().sessionGeneration,
						organizationId,
						'listOrganizationMachines',
					],
				},
				{ cancelRefetch: false },
			);
		});
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	const revoke = element('[aria-label="Studio"] [data-sb-confirm-phase]', HTMLButtonElement);
	await act(async () => revoke.click());
	await act(async () => {
		vi.advanceTimersByTime(180);
	});
	await click('Confirm revoke');
	await act(async () => {
		vi.advanceTimersByTime(150);
	});
	const dialog = element('[role="alertdialog"]', HTMLElement);
	failure = 'centralFault';
	await refresh();
	expect(central.sent.filter((sent) => sent.call === 'listOrganizationMachines')).toHaveLength(2);
	expect(document.querySelector('[role="alertdialog"]')).toBe(dialog);
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
	failure = 'notPermitted';
	await refresh();
	expect(document.querySelector('[data-machine-row]')).toBeNull();
	expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it('keeps workspace switches after a background workspace fault until access is refused', async () => {
	let failure: 'centralFault' | 'notPermitted' | undefined;
	const central = scriptedCentral({
		reply: ({ call }) => {
			if (call === 'listOrganizationWorkspaces')
				return failure
					? { kind: 'refuse', reason: { kind: failure } }
					: { kind: 'answer', body: catalog };
			return { kind: 'answer', body: first };
		},
	});
	await mount(central);
	const store = stores.at(-1);
	if (!store) throw new Error('Missing machine store');
	const refresh = async (): Promise<void> =>
		act(async () => {
			await store.queryClient.invalidateQueries(
				{
					queryKey: [
						'central',
						store.getSnapshot().sessionGeneration,
						organizationId,
						'listOrganizationWorkspaces',
					],
				},
				{ cancelRefetch: false },
			);
		});
	const toggle = element(
		'[data-machine-workspace-row][aria-label="Design"] button',
		HTMLButtonElement,
	);
	failure = 'centralFault';
	await refresh();
	expect
		.soft(document.querySelector('[data-machine-workspace-row][aria-label="Design"] button'))
		.toBe(toggle);
	failure = 'notPermitted';
	await refresh();
	expect(
		document.querySelector('[data-machine-workspace-row][aria-label="Design"] button'),
	).toBeNull();
	expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
	expect(central.sent.filter((sent) => sent.call === 'listOrganizationWorkspaces')).toHaveLength(3);
});

function expectOwnerFailure(message: string): void {
	expect(document.querySelector('[data-machine-row]')).toBeNull();
	expect(document.body.textContent).toContain(message);
	expect(document.body.textContent).not.toContain('Read-only access');
	expect(
		[...document.querySelectorAll('h2')].some((heading) => heading.textContent === 'Machines'),
	).toBe(false);
	expect(
		document.querySelector('[data-sb-top-bar="desktop"] button:has(.lucide-refresh-cw)'),
	).not.toBeNull();
}
it.each(['authorityLapsed', 'notPermitted'] as const)(
	'preserves the Machines screen on %s and observes recovery without a click',
	async (reason) => {
		const lifecycle = signedInPersonLink.lifecycle;
		if (!lifecycle) throw new Error('Missing link lifecycle');
		let denied = false;
		const central = scriptedCentral({
			reply: ({ call }) => {
				if (denied)
					return {
						kind: 'refuse',
						reason:
							reason === 'notPermitted'
								? { kind: 'notPermitted' }
								: { kind: 'authorityLapsed', cause: 'expired' },
					};
				return { kind: 'answer', body: call === 'listOrganizationMachines' ? first : catalog };
			},
		});
		const caught = vi.fn();
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		await mount(
			{
				...central,
				ports: {
					...central.ports,
					lifecycle: { ...lifecycle, isVisible: () => true, random: () => 0.5 },
				},
			},
			organizationId,
			caught,
		);
		const current = stores.at(-1);
		if (!current) throw new Error('Missing machine store');
		expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
		denied = true;
		await act(async () => {
			await current.queryClient.invalidateQueries(
				{ predicate: (query) => query.queryKey[3] === 'listOrganizationMachines' },
				{ cancelRefetch: false },
			);
		});
		expect(caught.mock.calls.some(([error]) => error instanceof TypeError)).toBe(false);
		expectOwnerFailure(
			reason === 'notPermitted'
				? 'You do not have permission to view machines.'
				: 'Machines could not be loaded right now. Try again.',
		);
		if (reason === 'notPermitted') {
			expect(document.body.textContent).not.toContain('Machines could not be loaded');
			return;
		}
		denied = false;
		await act(async () => {
			await vi.advanceTimersByTimeAsync(5000);
		});
		expect(current.getSnapshot().status).toBe('open');
		expect(central.linksOpened()).toBeGreaterThan(1);
		expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
		expect(document.body.textContent).not.toContain('Machines could not be loaded');
	},
);

it('keeps owner authority and host controls after an unexpected inventory error and retries from the panel', async () => {
	const central = scriptedCentral({
		reply: ({ call }) => ({
			kind: 'answer',
			body: call === 'listOrganizationMachines' ? first : catalog,
		}),
	});
	const original = directoryQueries.machinesInventoryQuery;
	const failure = new Error('Inventory decoding failed');
	let fail = true;
	const spy = vi
		.spyOn(directoryQueries, 'machinesInventoryQuery')
		.mockImplementation((store, nextId) => {
			const options = original(store, nextId);
			return {
				...options,
				queryFn: async (context) => {
					if (fail) throw failure;
					return options.queryFn(context);
				},
			};
		});
	try {
		const caught = vi.fn();
		await mount(central, organizationId, caught);
		expect(caught.mock.calls.some(([error]) => error === failure)).toBe(true);
		expectOwnerFailure('Machines could not be loaded right now. Try again.');
		fail = false;
		await click('Retry');
		expect(document.querySelector('[data-machine-row]')?.textContent).toContain('Studio');
	} finally {
		spy.mockRestore();
	}
});
