// @vitest-environment jsdom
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
import type { SignInIslandState } from '../sign-in-island-state';
import { click, until, uuid7 } from '../workspace-members-test-harness';

const ws1 = uuid7('61');
const ws2 = uuid7('62');

const boardsText = (): string =>
	document.querySelector('[data-sb-view="boards-inbox"]')?.textContent ?? '';

let root: Root;
let activeStores: PersonLinkStore[] = [];

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(async () => {
	vi.restoreAllMocks();
	for (const store of activeStores) store.close();
	activeStores = [];
	await act(async () => root.unmount());
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

async function flushTurns(turns = 12): Promise<void> {
	if (turns <= 0) return;
	await act(async () => Promise.resolve());
	return flushTurns(turns - 1);
}

function makeIslandState(): SignInIslandState {
	return {
		kind: 'organization-admin',
		organizationId,
		organizationName: 'Org',
		viewerPersonId: uuid7('99'),
		operationId: firstOperationId,
		showPeopleLink: true,
		navigation: {
			personId: uuid7('99'),
			email: 'owner@example.invalid',
			displayName: 'Owner',
			activeOrganization: { organizationId, organizationName: 'Org', role: 'owner' },
			choices: [],
			destinations: ['/organization-admin', '/people', '/machines'],
			activeDestination: '/organization-admin',
		},
	};
}

function renderManage(central: ReturnType<typeof createLiveCentral>): Promise<void> {
	return act(async () =>
		root.render(
			createElement(
				PersonLinkStoreProvider,
				{ value: central.store },
				createElement(OrganizationAdmin, {
					organizationId,
					organizationName: 'Org',
					operationId: firstOperationId,
					showPeopleLink: false,
					viewerPersonId: uuid7('99'),
					ports: central.ports,
					lookupAddMemberCandidate: async () => ({ kind: 'not-found' }),
				}),
			),
		),
	);
}

async function unmountAndRecreateRoot(): Promise<void> {
	await act(async () => root.unmount());
	root = createRoot(document.body.appendChild(document.createElement('div')));
}

async function mountBoards(store: PersonLinkStore): Promise<void> {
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

it('B1: returning to Manage applies fresh data after notice while away, >16s stale return, and preserves 2 loaded pages', async () => {
	let nowMs = 2_000_000;
	const spyNow = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
	let version = 1;
	const central = createLiveCentral(({ call, body }) => {
		if (call === 'readOrganizationChangeRecords') return { kind: 'answer', body: noRecords };
		if (call === 'listOrganizationWorkspaces') {
			if (body['after'] === ws1)
				return {
					kind: 'answer',
					body: { workspaces: [workspaceEntry(ws2, `Beta v${version}`)], next: null },
				};
			return {
				kind: 'answer',
				body: { workspaces: [workspaceEntry(ws1, `Alpha v${version}`)], next: ws1 },
			};
		}
		throw new Error('Unexpected ' + call);
	});
	activeStores.push(central.store);

	// 1. Load Manage (`Alpha v1`), unmount (leave Manage), mutate to `v2` + notice, return -> `Alpha v2` renders!
	await renderManage(central);
	await until(
		'initial Alpha v1 loaded',
		() =>
			document.querySelector(`[data-workspace-row="${ws1}"]`)?.textContent?.includes('Alpha v1') ===
			true,
	);
	await unmountAndRecreateRoot();
	version = 2;
	await act(async () => central.notify(['workspaces']));
	await renderManage(central);
	await until(
		'return after notice renders Alpha v2 (not discarded as stale)',
		() =>
			document.querySelector(`[data-workspace-row="${ws1}"]`)?.textContent?.includes('Alpha v2') ===
			true,
	);

	// 2. Return after >16s stale (no notice): mutate to `v3`, advance clock +16s, unmount & remount -> `Alpha v3` renders!
	await unmountAndRecreateRoot();
	nowMs += 16_000;
	version = 3;
	await renderManage(central);
	await until(
		'return after >16s renders Alpha v3',
		() =>
			document.querySelector(`[data-workspace-row="${ws1}"]`)?.textContent?.includes('Alpha v3') ===
			true,
	);

	// 3. 2-page preservation across return: load page 2 (`Beta v3`), unmount & remount, mutate to `v4` + notice -> BOTH `Alpha v4` & `Beta v4` render!
	await click('Load more workspaces');
	await until(
		'page 2 Beta v3 loaded',
		() =>
			document.querySelector(`[data-workspace-row="${ws2}"]`)?.textContent?.includes('Beta v3') ===
			true,
	);
	await unmountAndRecreateRoot();
	version = 4;
	await act(async () => central.notify(['workspaces']));
	await renderManage(central);
	await until(
		'return after 2-page load renders Alpha v4 and preserves Beta v4',
		() =>
			document.querySelector(`[data-workspace-row="${ws1}"]`)?.textContent?.includes('Alpha v4') ===
				true &&
			document.querySelector(`[data-workspace-row="${ws2}"]`)?.textContent?.includes('Beta v4') ===
				true,
	);
	spyNow.mockRestore();
});

it('B3 + F3: Manage shows unavailable copy (never empty copy) when failed/refused, clears overview-load errors on recovery, and preserves action status messages', async () => {
	let auditMode: 'drop' | 'centralFault' | 'notPermitted' | 'ok' = 'drop';
	const central = createLiveCentral(({ call }) => {
		if (call === 'readOrganizationChangeRecords') {
			if (auditMode === 'drop') return { kind: 'drop' };
			if (auditMode === 'centralFault') return { kind: 'refuse', reason: { kind: 'centralFault' } };
			if (auditMode === 'notPermitted') return { kind: 'refuse', reason: { kind: 'notPermitted' } };
			return { kind: 'answer', body: noRecords };
		}
		if (call === 'listOrganizationWorkspaces')
			return { kind: 'answer', body: { workspaces: [workspaceEntry(ws1, 'Alpha')], next: null } };
		if (call === 'revokeOrganizationMachineEnrollment')
			return { kind: 'refuse', reason: { kind: 'notPermitted' } };
		throw new Error('Unexpected ' + call);
	});
	activeStores.push(central.store);

	const expectUnavailableNotEmpty = (): void => {
		const body = document.body.textContent ?? '';
		expect(body).toContain('Workspaces unavailable. Refresh to try again.');
		expect(body).toContain('Change records unavailable. Refresh to try again.');
		expect(body).not.toContain('Active Workspaces (0)');
		expect(body).not.toContain('No active workspaces yet.');
		expect(body).not.toContain('No change records yet.');
	};

	// 1. Dropped first load -> error & unavailable copy shown (never empty) -> reconnect recovers -> `#status` cleared to ''!
	await renderManage(central);
	await until(
		'dropped first load error shown',
		() =>
			document.querySelector('#status')?.textContent ===
			'Change records are unavailable. Refresh to try again.',
	);
	expectUnavailableNotEmpty();
	auditMode = 'ok';
	await act(async () => central.reconnect());
	await until(
		'reconnect recovered rows and cleared overview-load status',
		() =>
			document.querySelector(`[data-workspace-row="${ws1}"]`) !== null &&
			document.querySelector('#status')?.textContent === '',
	);
	expect(document.body.textContent).toContain('Active Workspaces (1)');
	expect(document.body.textContent).not.toContain('Workspaces unavailable. Refresh to try again.');

	// 2. Fresh mount with initial `centralFault` -> error & unavailable copy shown -> `workspaces` notice recovers -> `#status` cleared to ''!
	await unmountAndRecreateRoot();
	const secondCentral = createLiveCentral(({ call }) => {
		if (call === 'readOrganizationChangeRecords') {
			if (auditMode === 'centralFault') return { kind: 'refuse', reason: { kind: 'centralFault' } };
			if (auditMode === 'notPermitted') return { kind: 'refuse', reason: { kind: 'notPermitted' } };
			return { kind: 'answer', body: noRecords };
		}
		if (call === 'listOrganizationWorkspaces') {
			if (auditMode === 'notPermitted') return { kind: 'refuse', reason: { kind: 'notPermitted' } };
			return { kind: 'answer', body: { workspaces: [workspaceEntry(ws1, 'Alpha')], next: null } };
		}
		if (call === 'createOrganizationWorkspace')
			return { kind: 'refuse', reason: { kind: 'notPermitted' } };
		throw new Error('Unexpected ' + call);
	});
	activeStores.push(secondCentral.store);
	auditMode = 'centralFault';
	await renderManage(secondCentral);
	await until(
		'initial centralFault error shown',
		() =>
			document.querySelector('#status')?.textContent ===
			'Switchboard could not load this information. Refresh to try again.',
	);
	expectUnavailableNotEmpty();
	auditMode = 'ok';
	await act(async () => secondCentral.notify(['workspaces']));
	await until(
		'notice recovered rows and cleared overview-load status',
		() =>
			document.querySelector(`[data-workspace-row="${ws1}"]`) !== null &&
			document.querySelector('#status')?.textContent === '',
	);

	// 2b. Live `notPermitted` refusal clears rows and shows unavailable copy (never empty) -> recovers cleanly on notice!
	auditMode = 'notPermitted';
	await act(async () => secondCentral.notify(['workspaces']));
	await until(
		'live notPermitted refusal shown',
		() =>
			document.querySelector(`[data-workspace-row="${ws1}"]`) === null &&
			document.querySelector('#status')?.textContent ===
				'Switchboard could not load this information. Refresh to try again.',
	);
	expectUnavailableNotEmpty();
	auditMode = 'ok';
	await act(async () => secondCentral.notify(['workspaces']));
	await until(
		'live notPermitted recovered rows and cleared status',
		() =>
			document.querySelector(`[data-workspace-row="${ws1}"]`) !== null &&
			document.querySelector('#status')?.textContent === '',
	);
	expect(document.body.textContent).not.toContain('Workspaces unavailable. Refresh to try again.');

	// 3. Action status (create refusal) is preserved across a subsequent live `workspaces` refresh!
	await click('New workspace');
	const nameInput = document.querySelector<HTMLInputElement>('#workspace-name');
	if (!nameInput) throw new Error('Missing workspace name input');
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
			nameInput,
			'Blocked WS',
		);
		nameInput.dispatchEvent(new Event('input', { bubbles: true }));
	});
	await click('Create workspace');
	await until(
		'action status shown',
		() => (document.querySelector('#status')?.textContent ?? '').length > 0,
	);
	const actionMessage = document.querySelector('#status')?.textContent ?? '';
	await act(async () => secondCentral.notify(['workspaces']));
	await flushTurns();
	expect(document.querySelector('#status')?.textContent).toBe(actionMessage);
});

it('N1: Load more clicked during a transiently failing refresh either loads page 2 or surfaces the load-more error', async () => {
	let failNextAudit = false;
	let failPage2 = false;
	let holdAudit: PromiseWithResolvers<void> | null = null;
	const central = createLiveCentral(async ({ call, body }) => {
		if (call === 'readOrganizationChangeRecords') {
			if (holdAudit) {
				const gate = holdAudit;
				holdAudit = null;
				await gate.promise;
			}
			if (failNextAudit) {
				failNextAudit = false;
				return { kind: 'refuse', reason: { kind: 'centralFault' } };
			}
			return { kind: 'answer', body: noRecords };
		}
		if (call === 'listOrganizationWorkspaces') {
			if (body['after'] === ws1) {
				if (failPage2) return { kind: 'refuse', reason: { kind: 'centralFault' } };
				return { kind: 'answer', body: { workspaces: [workspaceEntry(ws2, 'Beta')], next: ws2 } };
			}
			if (body['after'] === ws2) return { kind: 'refuse', reason: { kind: 'centralFault' } };
			return { kind: 'answer', body: { workspaces: [workspaceEntry(ws1, 'Alpha')], next: ws1 } };
		}
		throw new Error('Unexpected ' + call);
	});
	activeStores.push(central.store);
	await renderManage(central);
	await until(
		'Alpha loaded',
		() => document.querySelector(`[data-workspace-row="${ws1}"]`) !== null,
	);

	// Sub-case A: refresh fails transiently (`centralFault`), queued Load more runs and loads Beta!
	failNextAudit = true;
	holdAudit = Promise.withResolvers<void>();
	const gateA = holdAudit;
	await act(async () => central.notify(['workspaces']));
	await until('refresh A held', () => holdAudit === null);
	await click('Load more workspaces');
	gateA.resolve();
	await until(
		'queued Load more loaded Beta after failing refresh',
		() => document.querySelector(`[data-workspace-row="${ws2}"]`) !== null,
	);

	// Sub-case B: refresh fails transiently AND queued Load more page 3 fails -> surfaces explicit error!
	failNextAudit = true;
	failPage2 = true;
	holdAudit = Promise.withResolvers<void>();
	const gateB = holdAudit;
	await act(async () => central.notify(['workspaces']));
	await until('refresh B held', () => holdAudit === null);
	await click('Load more workspaces');
	gateB.resolve();
	await until(
		'queued Load more surfaced failure message',
		() =>
			document.querySelector('#status')?.textContent ===
			'More workspaces could not be loaded right now. Try again.',
	);
});

it('B2 + N2: Boards renders visible refusal states (never empty copy) and keeps authorityLapsed calls strictly bounded', async () => {
	type DirMode = 'ok' | 'notPermitted' | 'authorityLapsed';
	function createBoardsHarness(
		initialDir: DirMode,
		allCallsLapse = false,
	): {
		readonly central: ReturnType<typeof createLiveCentral>;
		readonly setDirMode: (mode: DirMode) => void;
	} {
		let dirMode: DirMode = initialDir;
		const central = createLiveCentral(({ call, body }) => {
			if (allCallsLapse && dirMode === 'authorityLapsed')
				return { kind: 'refuse', reason: { kind: 'authorityLapsed', cause: 'expired' } };
			if (call === 'listOrganizationWorkspaces') {
				if (dirMode === 'notPermitted') return { kind: 'refuse', reason: { kind: 'notPermitted' } };
				if (dirMode === 'authorityLapsed')
					return { kind: 'refuse', reason: { kind: 'authorityLapsed', cause: 'expired' } };
				return {
					kind: 'answer',
					body: { workspaces: [workspaceEntry(ws1, 'Design')], next: null },
				};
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
											threadId: uuid7('c1'),
											title: 'Design Roadmap',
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
			setDirMode: (mode): void => {
				dirMode = mode;
			},
		};
	}

	// 1. Live `notPermitted`: visible refusal copy, NO "No threads match." / "Inbox 0", recovers on permission restore + notice!
	const livePerm = createBoardsHarness('ok');
	await mountBoards(livePerm.central.store);
	await until('Boards loaded Design Roadmap', () => boardsText().includes('Design Roadmap'));
	livePerm.setDirMode('notPermitted');
	await act(async () => livePerm.central.notify(['workspaces']));
	await until(
		'Boards shows visible notPermitted alert',
		() =>
			boardsText().includes('You do not have permission to read this board.') &&
			!boardsText().includes('Design Roadmap'),
	);
	expect(boardsText()).not.toContain('No threads match.');
	expect(boardsText()).not.toContain('Inbox 0');
	livePerm.setDirMode('ok');
	await act(async () => livePerm.central.notify(['workspaces']));
	await until(
		'Boards recovered after permission restored',
		() =>
			boardsText().includes('Design Roadmap') &&
			!boardsText().includes('You do not have permission to read this board.'),
	);

	// 2. N2 exact repro: live `authorityLapsed` on `listOrganizationWorkspaces` ONLY (`all: false`) -> visible sign-in refusal + bounded calls (`<= 6`)!
	await unmountAndRecreateRoot();
	const liveLapse = createBoardsHarness('ok', false);
	await mountBoards(liveLapse.central.store);
	await until('liveLapse Boards loaded', () => boardsText().includes('Design Roadmap'));
	const callsBeforeLapse = liveLapse.central.sent.length;
	liveLapse.setDirMode('authorityLapsed');
	await act(async () => liveLapse.central.notify(['workspaces']));
	await until(
		'Boards shows visible authorityLapsed alert',
		() =>
			boardsText().includes('Sign in again to view this board.') &&
			!boardsText().includes('Design Roadmap'),
	);
	await flushTurns(20);
	expect(boardsText()).not.toContain('No threads match.');
	expect(liveLapse.central.sent.length - callsBeforeLapse).toBeLessThanOrEqual(6);

	// 3. Initial load `authorityLapsed` (`all: false` and `all: true`) -> visible alert, NO "No threads match.", bounded calls (`<= 6`)!
	async function verifyInitialLapse(allCallsLapse: boolean): Promise<void> {
		await unmountAndRecreateRoot();
		const initialLapse = createBoardsHarness('authorityLapsed', allCallsLapse);
		await mountBoards(initialLapse.central.store);
		await until(`initial authorityLapsed (all=${String(allCallsLapse)}) shows visible alert`, () =>
			boardsText().includes('Sign in again to view this board.'),
		);
		await flushTurns(20);
		expect(boardsText()).not.toContain('No threads match.');
		expect(initialLapse.central.sent.length).toBeLessThanOrEqual(6);
	}
	await verifyInitialLapse(false);
	await verifyInitialLapse(true);
});

it('B5 + N1b: leaving and returning to Manage while first load or live refresh is in flight settles rows or refusal cleanly, and notice during page-2 load never drops page 2 on transient refresh failure', async () => {
	function createHeldCentral(
		holdOn: 'readOrganizationChangeRecords' | 'listOrganizationWorkspaces',
	): {
		readonly central: ReturnType<typeof createLiveCentral>;
		readonly hold: () => PromiseWithResolvers<void>;
		readonly setVersion: (next: number) => void;
		readonly setAuditFailure: (next: 'none' | 'centralFault') => void;
	} {
		let gate: PromiseWithResolvers<void> | null = null;
		let version = 1;
		let auditFailure: 'none' | 'centralFault' = 'none';
		const central = createLiveCentral(async ({ call, body }) => {
			const snapshot = version;
			if (call === holdOn && gate !== null && body['after'] !== ws1) {
				const current = gate;
				gate = null;
				await current.promise;
			}
			if (call === 'readOrganizationChangeRecords')
				return auditFailure === 'centralFault'
					? { kind: 'refuse', reason: { kind: 'centralFault' } }
					: { kind: 'answer', body: noRecords };
			if (call === 'listOrganizationWorkspaces')
				return body['after'] === ws1
					? {
							kind: 'answer',
							body: { workspaces: [workspaceEntry(ws2, `Beta v${snapshot}`)], next: null },
						}
					: {
							kind: 'answer',
							body: { workspaces: [workspaceEntry(ws1, `Alpha v${snapshot}`)], next: ws1 },
						};
			throw new Error('Unexpected ' + call);
		});
		activeStores.push(central.store);
		return {
			central,
			hold: (): PromiseWithResolvers<void> => {
				gate = Promise.withResolvers<void>();
				return gate;
			},
			setVersion: (next): void => {
				version = next;
			},
			setAuditFailure: (next): void => {
				auditFailure = next;
			},
		};
	}

	// 1 & 2. First load in flight (held on readOrganizationChangeRecords, then listOrganizationWorkspaces), leave Manage, return, release -> Alpha v1 renders (never stuck on skeleton).
	for (const holdOn of ['readOrganizationChangeRecords', 'listOrganizationWorkspaces'] as const) {
		await unmountAndRecreateRoot();
		const { central, hold } = createHeldCentral(holdOn);
		const gate = hold();
		await renderManage(central);
		await until(`held first load on ${holdOn}`, () =>
			central.sent.some((entry) => entry.call === holdOn),
		);
		await unmountAndRecreateRoot();
		await renderManage(central);
		gate.resolve();
		await until(`returned Manage rendered Alpha v1 (${holdOn})`, () =>
			(document.body.textContent ?? '').includes('Alpha v1'),
		);
		expect(document.querySelector('[aria-label="Loading workspaces"]')).toBeNull();
	}

	// 3. First load in flight, leave Manage, return, release with `centralFault` refusal -> error banner & unavailable copy shown (never stuck on skeleton).
	await unmountAndRecreateRoot();
	{
		const { central, hold, setAuditFailure } = createHeldCentral('readOrganizationChangeRecords');
		setAuditFailure('centralFault');
		const gate = hold();
		await renderManage(central);
		await until('held failing first load', () =>
			central.sent.some((entry) => entry.call === 'readOrganizationChangeRecords'),
		);
		await unmountAndRecreateRoot();
		await renderManage(central);
		gate.resolve();
		await until(
			'returned Manage surfaced centralFault instead of hanging on skeleton',
			() =>
				document.querySelector('#status')?.textContent ===
					'Switchboard could not load this information. Refresh to try again.' &&
				(document.body.textContent ?? '').includes('Workspaces unavailable. Refresh to try again.'),
		);
		expect(document.querySelector('[aria-label="Loading workspaces"]')).toBeNull();
	}

	// 4. Live refresh in flight (held on readOrganizationChangeRecords and listOrganizationWorkspaces), leave Manage, return, release -> fresh Alpha v2 renders.
	for (const holdOn of ['readOrganizationChangeRecords', 'listOrganizationWorkspaces'] as const) {
		await unmountAndRecreateRoot();
		const { central, hold, setVersion } = createHeldCentral(holdOn);
		await renderManage(central);
		await until(`initial v1 loaded (${holdOn})`, () =>
			(document.body.textContent ?? '').includes('Alpha v1'),
		);
		setVersion(2);
		const gate = hold();
		const before = central.sent.length;
		await act(async () => central.notify(['workspaces']));
		await until(`held live refresh on ${holdOn}`, () =>
			central.sent.slice(before).some((entry) => entry.call === holdOn),
		);
		await unmountAndRecreateRoot();
		await renderManage(central);
		gate.resolve();
		await until(`returned Manage rendered Alpha v2 (${holdOn})`, () =>
			(document.body.textContent ?? '').includes('Alpha v2'),
		);
	}

	// 5. N1b: notice arrives while page 2 is loading, then the refresh fails transiently -> Beta v1 loads or status surfaces load-more error (never silently lost).
	await unmountAndRecreateRoot();
	{
		const { central, hold, setAuditFailure } = createHeldCentral('readOrganizationChangeRecords');
		await renderManage(central);
		await until('N1b initial v1 loaded', () =>
			(document.body.textContent ?? '').includes('Alpha v1'),
		);
		setAuditFailure('centralFault');
		const gate = hold();
		await click('Load more workspaces');
		await act(async () => central.notify(['workspaces']));
		gate.resolve();
		await until(
			'N1b loaded Beta v1 or surfaced load-more error',
			() =>
				(document.body.textContent ?? '').includes('Beta v1') ||
				(document.querySelector('#status')?.textContent ?? '') !== '',
		);
	}
});
