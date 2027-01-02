// @vitest-environment jsdom
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { signedInPersonLink } from '../live-switchboard-shell';
import { OrganizationAdmin } from '../organization-admin';
import { renderOrganizationAdminIsland } from '../organization-admin-island';
import {
	createLiveCentral,
	firstOperationId,
	noRecords,
	organizationId,
	workspaceEntry,
} from '../organization-admin-test-harness';
import { PersonLinkStoreProvider, type PersonLinkStore } from '../person-link-store';
import { signedInAppStateSchema } from '../sign-in-island-state';
import { click, person, until, uuid7 } from '../workspace-members-test-harness';
import {
	initialOverviewSyncState,
	isOverviewLoaded,
	overviewViewOf,
	reduceOverviewSyncState,
	targetPagesForOverviewRefresh,
	type LoadedOrganizationAdminOverview,
	type OverviewSyncEvent,
	type OverviewSyncState,
} from './organization-admin-live-observers';

const ws1 = uuid7('11');
const ws2 = uuid7('12');
const ws3 = uuid7('13');

function makeIslandState(): ReturnType<typeof signedInAppStateSchema.parse> {
	return signedInAppStateSchema.parse({
		kind: 'signed-in-app',
		centralWebSocketOrigin: null,
		navigation: {
			page: '/organization-admin',
			personId: person.viewer,
			activeOrganization: { organizationId, organizationName: 'Org', role: 'owner' },
			choices: [{ organizationId, organizationName: 'Org', role: 'owner' }],
			showOrganizationAdmin: true,
			destinations: ['/approvals'],
		},
		initialRouteContext: {
			kind: 'organization-admin',
			operationId: firstOperationId,
			viewerPersonId: person.viewer,
		},
	});
}

function clickTab(label: string): Promise<void> {
	const tab = Array.from(document.querySelectorAll('[role="tab"]')).find((el) =>
		el.textContent?.includes(label),
	);
	if (!(tab instanceof HTMLElement)) throw new Error(`Missing tab ${label}`);
	return act(async () => {
		tab.click();
		await vi.dynamicImportSettled();
	});
}

async function flushTurns(turns = 12): Promise<void> {
	if (turns <= 0) return;
	await act(async () => Promise.resolve());
	return flushTurns(turns - 1);
}

let root: Root;
const activeStores: PersonLinkStore[] = [];
beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
	await act(async () => root.unmount());
	for (const store of activeStores.splice(0)) store.close();
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	window.history.replaceState(null, '', '/');
});

function sampleOverview(cursor: string | null): LoadedOrganizationAdminOverview {
	const entry = {
		workspace: { workspaceId: ws1, name: 'Alpha', description: '', state: 'active' as const },
		callerMembership: 'activeManager' as const,
	};
	return {
		kind: 'loaded',
		records: [],
		auditAccess: 'available',
		workspaces: [entry.workspace],
		workspaceEntries: [entry],
		nextWorkspacesCursor: cursor,
		workspacesCoveredRange: { afterExclusive: null, throughInclusive: cursor },
	};
}

it('enforces OverviewSyncState invariants across 200 generated sequences and pinned transitions', () => {
	const kinds = [
		'start-initial',
		'initial-succeeded',
		'initial-failed',
		'start-refresh',
		'refresh-succeeded',
		'refresh-refused',
		'refresh-unavailable',
		'start-load-more',
		'load-more-succeeded',
		'load-more-failed',
		'reset',
	] as const;
	let cases = 0;
	hegel.test(
		(testCase) => {
			const steps = testCase.draw(
				generators.arrays(generators.sampledFrom(kinds), { minSize: 1, maxSize: 30 }),
			);
			let state: OverviewSyncState = initialOverviewSyncState();
			let clock = 0;
			for (const kind of steps) {
				const prev = state;
				const nextClock = kind === 'reset' ? 0 : ++clock;
				const event: OverviewSyncEvent =
					kind === 'initial-succeeded'
						? { kind, overview: sampleOverview(ws1), startedAt: nextClock, loadedPages: 1 }
						: kind === 'initial-failed'
							? { kind, overview: { kind: 'unavailable' }, startedAt: nextClock }
							: kind === 'refresh-succeeded'
								? {
										kind,
										overview: sampleOverview(ws2),
										startedAt: nextClock,
										loadedPages: targetPagesForOverviewRefresh(state),
										seenCursors: new Set([ws2]),
									}
								: kind === 'refresh-refused'
									? {
											kind,
											overview: { kind: 'refused', reason: 'notPermitted' },
											startedAt: nextClock,
										}
									: kind === 'load-more-succeeded'
										? {
												kind,
												overview: sampleOverview(ws3),
												baseStartedAt: state.latestStartedAt,
												nextCursor: ws3,
											}
										: kind === 'load-more-failed'
											? { kind, baseStartedAt: state.latestStartedAt }
											: { kind };
				state = reduceOverviewSyncState(state, event);
				if (kind !== 'reset')
					expect(state.latestStartedAt).toBeGreaterThanOrEqual(prev.latestStartedAt);
				if (isOverviewLoaded(state)) {
					expect(state.loadedPages).toBeGreaterThanOrEqual(1);
					expect(overviewViewOf(state).kind).toBe('loaded');
				}
				if (isOverviewLoaded(prev) && (kind === 'initial-failed' || kind === 'refresh-unavailable'))
					expect(isOverviewLoaded(state)).toBe(true);
				if (kind === 'refresh-refused') expect(state.kind).toBe('refused');
			}
			cases += 1;
		},
		{ testCases: 200, derandomize: true, database: hegel.Database.disabled },
	);
	expect(cases).toBe(200);
	let s = reduceOverviewSyncState(initialOverviewSyncState(), {
		kind: 'initial-succeeded',
		overview: sampleOverview(ws1),
		startedAt: 1,
	});
	s = reduceOverviewSyncState(s, { kind: 'start-load-more' });
	s = reduceOverviewSyncState(s, { kind: 'start-refresh' });
	expect(targetPagesForOverviewRefresh(s)).toBe(2);
	s = reduceOverviewSyncState(s, { kind: 'start-load-more' });
	expect(s.kind).toBe('refreshing-load-more');
	expect(reduceOverviewSyncState(s, { kind: 'refresh-unavailable' }).kind).toBe('ready');
});

it('covers C1/C5/C6/C7/G2/G3/G4 on Manage: load-more vs refresh, page-2 fault, shrink, draft/focus/scroll, machines, cross-call eviction & reconnect', async () => {
	let version = 1;
	let failPage2: 'none' | 'centralFault' | 'notPermitted' = 'none';
	let refuseAudit: 'none' | 'centralFault' | 'notPermitted' = 'none';
	let shrinkToOnePage = false;
	let holdNextPage2: PromiseWithResolvers<void> | null = null;
	let holdNextOverview: PromiseWithResolvers<void> | null = null;
	let machineState: 'active' | 'revoked' = 'active';
	let lapseOnOtherCall = false;
	const publishedEvents: { readonly cleared?: boolean }[] = [];

	const central = createLiveCentral(async ({ call, body }) => {
		if (call === 'lookupOrganizationWorkspace' && lapseOnOtherCall)
			return { kind: 'refuse', reason: { kind: 'authorityLapsed', cause: 'expired' } };
		if (call === 'readOrganizationChangeRecords') {
			if (holdNextOverview) await holdNextOverview.promise;
			if (refuseAudit !== 'none') return { kind: 'refuse', reason: { kind: refuseAudit } };
			return { kind: 'answer', body: noRecords };
		}
		if (call === 'listOrganizationMachines') {
			return {
				kind: 'answer',
				body: {
					machines: [
						{
							machineId: uuid7('90'),
							enrollmentId: uuid7('91'),
							enrollmentGeneration: 1,
							label: 'Atlas',
							state: machineState,
							presence: { kind: 'connected', connectedSinceMillis: 1 },
							createdAtMillis: 1,
							updatedAtMillis: 2,
							allowedWorkspaces: [],
						},
					],
					next: null,
				},
			};
		}
		if (call === 'listOrganizationWorkspaces') {
			const after = body['after'];
			if (after === null || after === undefined)
				return {
					kind: 'answer',
					body: {
						workspaces: [workspaceEntry(ws1, `Alpha v${version}`)],
						next: shrinkToOnePage ? null : ws1,
					},
				};
			if (after === ws1) {
				const snapshotVersion = version;
				if (holdNextPage2) {
					const gate = holdNextPage2;
					holdNextPage2 = null;
					await gate.promise;
				}
				if (failPage2 !== 'none') return { kind: 'refuse', reason: { kind: failPage2 } };
				return {
					kind: 'answer',
					body: { workspaces: [workspaceEntry(ws2, `Beta v${snapshotVersion}`)], next: ws2 },
				};
			}
			return {
				kind: 'answer',
				body: { workspaces: [workspaceEntry(ws3, `Gamma v${version}`)], next: null },
			};
		}
		throw new Error('Unexpected ' + call);
	});
	activeStores.push(central.store);
	await act(async () =>
		root.render(
			createElement(
				PersonLinkStoreProvider,
				{ value: central.store },
				createElement(OrganizationAdmin, {
					organizationId,
					organizationName: 'Org',
					operationId: firstOperationId,
					showPeopleLink: false,
					ports: central.ports,
					machines: { href: '/machines' },
					onWorkspacesChanged: (_items, meta) => {
						publishedEvents.push(meta?.cleared === undefined ? {} : { cleared: meta.cleared });
					},
				}),
			),
		),
	);
	await until('page 1 loaded', () => document.body.textContent?.includes('Alpha v1') === true);
	await until(
		'machines summary loaded',
		() =>
			document
				.querySelector('[data-workspaces-machines-summary]')
				?.textContent?.includes('1 active') === true,
	);

	// C5 Order A: notice while page 2 is loading -> fresh 2 pages, stale v1 page-2 dropped, no stuck spinner.
	holdNextPage2 = Promise.withResolvers<void>();
	const stalePage2 = holdNextPage2;
	await click('Load more workspaces');
	await until('stale page-2 read captured v1', () => holdNextPage2 === null);
	version = 2;
	await act(async () => central.notify(['workspaces']));
	await until(
		'both fresh pages loaded',
		() =>
			document.body.textContent?.includes('Alpha v2') === true &&
			document.body.textContent?.includes('Beta v2') === true,
	);
	stalePage2.resolve();
	await flushTurns();
	expect(document.body.textContent).toContain('Beta v2');
	expect(document.body.textContent).not.toContain('Beta v1');
	const loadMoreBtn = Array.from(document.querySelectorAll('button')).find(
		(btn) => btn.textContent?.trim() === 'Load more workspaces',
	);
	expect(loadMoreBtn?.disabled).toBe(false);

	// C1 + C7: Create sheet draft, DOM identity, value, focus, scrollTop, control then notify.
	await click('New workspace');
	const nameInput = document.querySelector('#workspace-name');
	if (!(nameInput instanceof HTMLInputElement)) throw new Error('Missing #workspace-name');
	document.documentElement.scrollTop = 120;
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
			nameInput,
			'Draft WS',
		);
		nameInput.dispatchEvent(new Event('input', { bubbles: true }));
		nameInput.focus();
	});
	version = 3;
	await act(async () => Promise.resolve());
	expect(document.body.textContent).toContain('Alpha v2');
	await act(async () => central.notify(['workspaces']));
	await until(
		'both pages refreshed to v3',
		() =>
			document.body.textContent?.includes('Alpha v3') === true &&
			document.body.textContent?.includes('Beta v3') === true,
	);
	expect(document.querySelector('#workspace-name')).toBe(nameInput);
	expect(nameInput.value).toBe('Draft WS');
	expect(document.activeElement).toBe(nameInput);
	expect(document.documentElement.scrollTop).toBe(120);

	// C5 + C6/G3: page-2 centralFault AND audit centralFault keep loaded 2-page overview intact.
	version = 4;
	failPage2 = 'centralFault';
	await act(async () => central.notify(['workspaces']));
	await flushTurns();
	expect(document.body.textContent).toContain('Alpha v3');
	expect(document.body.textContent).toContain('Beta v3');
	failPage2 = 'none';
	refuseAudit = 'centralFault';
	await act(async () => central.notify(['workspaces']));
	await flushTurns();
	expect(document.body.textContent).toContain('Alpha v3');
	expect(document.body.textContent).toContain('Beta v3');
	refuseAudit = 'none';

	// C5 Order B: Load more clicked while refresh is running -> refresh finishes, then page 3 loads.
	version = 5;
	holdNextOverview = Promise.withResolvers<void>();
	await act(async () => central.notify(['workspaces']));
	await act(async () => loadMoreBtn?.click());
	holdNextOverview.resolve();
	holdNextOverview = null;
	await until(
		'all 3 pages fresh',
		() =>
			document.body.textContent?.includes('Alpha v5') === true &&
			document.body.textContent?.includes('Beta v5') === true &&
			document.body.textContent?.includes('Gamma v5') === true,
	);

	// C5 shrink to 1 page drops Load more; machines notice updates summary live.
	version = 6;
	shrinkToOnePage = true;
	machineState = 'revoked';
	await act(async () => central.notify(['workspaces', 'machines']));
	await until(
		'shrunk to 1 page & machines updated',
		() =>
			document.body.textContent?.includes('Alpha v6') === true &&
			document.body.textContent?.includes('Beta v5') === false &&
			document
				.querySelector('[data-workspaces-machines-summary]')
				?.textContent?.includes('1 revoked') === true,
	);

	// C6 + G2 + G4: authorityLapsed from a DIFFERENT call clears Manage + composer, then reconnect recovers.
	lapseOnOtherCall = true;
	await act(async () => {
		await central.store.sendOnce({
			call: 'lookupOrganizationWorkspace',
			body: { workspaceId: ws1 },
		});
	});
	await until(
		'cross-call authorityLapsed cleared Manage & composer',
		() =>
			document.querySelector(`[data-workspace-row="${ws1}"]`) === null &&
			publishedEvents.some((ev) => ev.cleared === true),
	);
	lapseOnOtherCall = false;
	version = 7;
	await act(async () => central.reconnect());
	await until(
		'reconnect recovered Manage after eviction',
		() => document.body.textContent?.includes('Alpha v7') === true,
	);

	// C6: direct notPermitted clears stale overview & composer immediately.
	refuseAudit = 'notPermitted';
	await act(async () => central.notify(['workspaces']));
	await until(
		'notPermitted cleared overview',
		() => document.querySelector(`[data-workspace-row="${ws1}"]`) === null,
	);

	// R9/U4: page-2 loadMore returning notPermitted clears loaded overview & composer immediately.
	refuseAudit = 'none';
	shrinkToOnePage = false;
	version = 8;
	await act(async () => central.notify(['workspaces']));
	await until('recovered page 1 with Load more', () =>
		document.body.textContent?.includes('Alpha v8'),
	);
	const clearedBefore = publishedEvents.filter((ev) => ev.cleared === true).length;
	failPage2 = 'notPermitted';
	await click('Load more workspaces');
	await until(
		'page-2 loadMore notPermitted cleared Manage & composer',
		() =>
			document.querySelector(`[data-workspace-row="${ws1}"]`) === null &&
			publishedEvents.filter((ev) => ev.cleared === true).length > clearedBefore,
	);
});

it('covers C2 + C6/G2/G3 on Boards: Manage first-load unavailable & centralFault keep Boards rows, partial Manage->Boards sees all, notPermitted clears Boards', async () => {
	function mountBoardsCentral(initialAudit: 'drop' | 'centralFault'): {
		readonly central: ReturnType<typeof createLiveCentral>;
		readonly setDirectoryMode: (mode: 'partial' | 'centralFault' | 'notPermitted') => void;
		readonly setAuditMode: (mode: 'ok' | 'centralFault' | 'drop') => void;
		readonly setIncludeThird: (value: boolean) => void;
	} {
		let directoryMode: 'partial' | 'centralFault' | 'notPermitted' = 'partial';
		let auditMode: 'ok' | 'centralFault' | 'drop' = initialAudit;
		let includeThird = false;
		const central = createLiveCentral(({ call, body }) => {
			if (call === 'readOrganizationChangeRecords') {
				if (auditMode === 'drop') return { kind: 'drop' };
				if (auditMode === 'centralFault')
					return { kind: 'refuse', reason: { kind: 'centralFault' } };
				return { kind: 'answer', body: noRecords };
			}
			if (call === 'listOrganizationWorkspaces') {
				if (directoryMode !== 'partial') return { kind: 'refuse', reason: { kind: directoryMode } };
				if (body['after'] === ws1)
					return {
						kind: 'answer',
						body: {
							workspaces: includeThird
								? [workspaceEntry(ws2, 'Docs'), workspaceEntry(ws3, 'Platform')]
								: [workspaceEntry(ws2, 'Docs')],
							next: null,
						},
					};
				return { kind: 'answer', body: { workspaces: [workspaceEntry(ws1, 'Design')], next: ws1 } };
			}
			if (call === 'listWorkspaceThreads')
				return {
					kind: 'answer',
					body: {
						threads:
							body['workspaceId'] === ws1
								? [
										{
											workspaceId: ws1,
											threadId: uuid7('a1'),
											title: 'Design Sprint',
											state: 'active',
											postCount: 1,
											lastActivityAtMs: 10,
											lastPostAtMs: 10,
											lastPostPreview: null,
											seatedActors: [],
										},
									]
								: [],
						next: null,
					},
				};
			if (call === 'fetchPersonInbox') return { kind: 'answer', body: { items: [], next: null } };
			if (call === 'listPersonApprovals')
				return { kind: 'answer', body: { kind: 'page', items: [], next: null } };
			if (call === 'personSessionApproval')
				return { kind: 'answer', body: { result: 'page', approvals: [], next: null } };
			if (call === 'mcpPerson')
				return { kind: 'answer', body: { result: 'approvals', approvals: [], next: null } };
			return { kind: 'answer', body: { machines: [], next: null } };
		});
		activeStores.push(central.store);
		vi.spyOn(signedInPersonLink, 'openPersonLink').mockImplementation(central.ports.openPersonLink);
		return {
			central,
			setDirectoryMode: (mode): void => {
				directoryMode = mode;
			},
			setAuditMode: (mode): void => {
				auditMode = mode;
			},
			setIncludeThird: (value): void => {
				includeThird = value;
			},
		};
	}

	async function mountIsland(store: PersonLinkStore): Promise<void> {
		window.history.replaceState(null, '', '/organization-admin');
		await act(async () =>
			root.render(
				createElement(
					PersonLinkStoreProvider,
					{ value: store },
					renderOrganizationAdminIsland(makeIslandState()),
				),
			),
		);
		await act(async () => vi.dynamicImportSettled());
		await act(async () => vi.dynamicImportSettled());
	}

	// 1. Boards loaded -> Manage first-load `unavailable` (drop) -> Boards keeps `Design Sprint`!
	const first = mountBoardsCentral('drop');
	await mountIsland(first.central.store);
	await until('Boards loaded Design Sprint & ws2', () => {
		const hasWs2 = first.central.sent.some(
			(c) => c.call === 'listWorkspaceThreads' && c.body['workspaceId'] === ws2,
		);
		return hasWs2 && document.body.textContent?.includes('Design Sprint') === true;
	});
	await clickTab('Manage');
	await until('Manage first-load unavailable shown', () =>
		Boolean(document.body.textContent?.includes('Change records are unavailable')),
	);
	await clickTab('Boards');
	expect(document.body.textContent).toContain('Design Sprint');

	// 2. Fresh mount: Boards loaded -> Manage first-load `centralFault` -> Boards keeps `Design Sprint`!
	await act(async () => root.unmount());
	root = createRoot(document.body.appendChild(document.createElement('div')));
	const second = mountBoardsCentral('centralFault');
	await mountIsland(second.central.store);
	await until('second Boards loaded Design Sprint', () =>
		Boolean(document.body.textContent?.includes('Design Sprint')),
	);
	await clickTab('Manage');
	await until('Manage first-load centralFault shown', () =>
		Boolean(document.body.textContent?.includes('could not load this information')),
	);
	await clickTab('Boards');
	expect(document.body.textContent).toContain('Design Sprint');

	// 3. C2 partial Manage -> Boards sees ws3 live; G3 centralFault keeps rows; G4 notPermitted clears Boards + rendered ⌘K matches!
	second.setAuditMode('ok');
	second.setIncludeThird(true);
	await act(async () => second.central.notify(['workspaces']));
	await until('Boards saw ws3 live', () =>
		second.central.sent.some(
			(c) => c.call === 'listWorkspaceThreads' && c.body['workspaceId'] === ws3,
		),
	);
	await act(async () => {
		window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'k' }));
		await vi.dynamicImportSettled();
	});
	const askInput = document.querySelector<HTMLInputElement>('[data-agent-surface-autofocus]');
	if (!askInput) throw new Error('Missing ⌘K composer input');
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
			askInput,
			'Design',
		);
		askInput.dispatchEvent(new Event('input', { bubbles: true }));
	});
	const composerShowsDesign = (): boolean =>
		Array.from(document.querySelectorAll('[data-agent-instant-match]')).some(
			(el) => el.textContent?.includes('Design') === true,
		);
	await until('⌘K composer lists Design before refusal', composerShowsDesign);
	second.setDirectoryMode('centralFault');
	await act(async () => second.central.notify(['workspaces']));
	await flushTurns();
	expect(document.body.textContent).toContain('Design Sprint');
	expect(composerShowsDesign()).toBe(true);
	second.setDirectoryMode('notPermitted');
	await act(async () => second.central.notify(['workspaces']));
	await until(
		'Boards and ⌘K composer cleared on notPermitted',
		() =>
			document.body.textContent?.includes('could not load this information') === true &&
			document.body.textContent?.includes('Design Sprint') === false &&
			!composerShowsDesign(),
	);
});
