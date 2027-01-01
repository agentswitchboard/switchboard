// @vitest-environment jsdom
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { OrganizationAdmin } from './organization-admin';
import {
	createLiveCentral,
	firstOperationId,
	noRecords,
	organizationId,
	workspaceEntry,
} from './organization-admin-test-harness';
import { PersonLinkStoreProvider, type PersonLinkStore } from './person-link-store';
import {
	initialGovernanceSheetSyncState,
	isGovernanceObserverActive,
	reduceGovernanceSheetSyncState,
	type GovernanceSheetSyncEvent,
} from './workspace-governance-live-observers';
import {
	click,
	closeSheet,
	createdAt,
	memberRecord,
	memberRow,
	membership,
	pendingJoinRequest,
	person,
	researchMembers,
	until,
	uuid7,
} from './workspace-members-test-harness';

const ws1 = uuid7('21');

let root: Root;
let activeStore: PersonLinkStore | null = null;
beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
	await act(async () => root.unmount());
	activeStore?.close();
	activeStore = null;
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it('enforces GovernanceSheetSyncState invariants across 200 generated event sequences', () => {
	const kinds = [
		'open',
		'page-loaded',
		'start-refresh',
		'refresh-succeeded',
		'refresh-failed',
		'authority-lost',
		'close',
	] as const;
	let cases = 0;
	hegel.test(
		(testCase) => {
			const steps = testCase.draw(
				generators.arrays(generators.sampledFrom(kinds), { minSize: 1, maxSize: 25 }),
			);
			let state = initialGovernanceSheetSyncState();
			let session = 0;
			for (const kind of steps) {
				const event: GovernanceSheetSyncEvent =
					kind === 'open'
						? { kind, workspaceId: ws1, session: ++session, openedAtMs: 1000 }
						: kind === 'close'
							? { kind }
							: kind === 'refresh-succeeded'
								? { kind, session, loadedPages: 2 }
								: { kind, session };
				state = reduceGovernanceSheetSyncState(state, event);
				if (state.kind === 'closed' || state.kind === 'open-authority-lost')
					expect(isGovernanceObserverActive(state)).toBe(false);
				else expect(state.loadedPages).toBeGreaterThanOrEqual(1);
			}
			cases += 1;
		},
		{ testCases: 200, derandomize: true, database: hegel.Database.disabled },
	);
	expect(cases).toBe(200);
});

it('covers C3, C4, C6 (incl. G2 cross-call eviction + reconnect + centralFault), C7, C8, and V4/R7 idle silence for Members and Join Requests', async () => {
	const joanReq = pendingJoinRequest(uuid7('f1'), person.joan);
	const raeReq = pendingJoinRequest(uuid7('f2'), person.rae);
	const adaMember = memberRecord(person.rae, 'workspaceOperator', uuid7('77'));
	const extraMember = memberRecord(person.viewer, 'workspaceManager', uuid7('78'));
	let membersList = [...researchMembers];
	let joinReqs = [joanReq];
	let holdFirstMembers: PromiseWithResolvers<void> | null = Promise.withResolvers<void>();
	let holdFirstJoinReqs: PromiseWithResolvers<void> | null = Promise.withResolvers<void>();
	let holdNextJoinRefresh: PromiseWithResolvers<void> | null = null;
	let memberFault: 'none' | 'centralFault' | 'notMember' = 'none';
	let joinFault: 'none' | 'centralFault' | 'notWorkspaceManager' = 'none';
	let lapseOnOtherCall = false;

	const central = createLiveCentral(async ({ call, body }) => {
		if (call === 'lookupOrganizationWorkspace' && lapseOnOtherCall) {
			return { kind: 'refuse', reason: { kind: 'authorityLapsed', cause: 'expired' } };
		}
		if (call === 'readOrganizationChangeRecords') return { kind: 'answer', body: noRecords };
		if (call === 'listOrganizationWorkspaces')
			return {
				kind: 'answer',
				body: { workspaces: [workspaceEntry(ws1, 'Research')], next: null },
			};
		if (call === 'workspaceMembership' && body['operation'] === 'listMembers') {
			const snapshot = [...membersList];
			if (holdFirstMembers) {
				const gate = holdFirstMembers;
				holdFirstMembers = null;
				await gate.promise;
			}
			if (memberFault === 'centralFault')
				return { kind: 'refuse', reason: { kind: 'centralFault' } };
			if (memberFault === 'notMember')
				return { kind: 'answer', body: { result: 'refused', reason: { kind: 'notMember' } } };
			return { kind: 'answer', body: { result: 'membersPage', members: snapshot, next: null } };
		}
		if (call === 'workspaceJoinRequest' && body['operation'] === 'listWorkspaceJoinRequests') {
			const snapshot = [...joinReqs];
			if (holdFirstJoinReqs) {
				const gate = holdFirstJoinReqs;
				holdFirstJoinReqs = null;
				await gate.promise;
			} else if (holdNextJoinRefresh) {
				const gate = holdNextJoinRefresh;
				holdNextJoinRefresh = null;
				await gate.promise;
			}
			if (joinFault === 'centralFault') return { kind: 'refuse', reason: { kind: 'centralFault' } };
			if (joinFault === 'notWorkspaceManager')
				return {
					kind: 'answer',
					body: { result: 'refused', reason: { kind: 'notWorkspaceManager' } },
				};
			return {
				kind: 'answer',
				body: { result: 'workspaceRequestsPage', requests: snapshot, next: null },
			};
		}
		if (call === 'workspaceJoinRequest' && body['operation'] === 'decideJoinRequest') {
			const settled = {
				...joanReq,
				state: 'approved' as const,
				resolutionReason: 'managerApproved' as const,
				decidedByPersonId: person.viewer,
				decidedAt: createdAt,
			};
			joinReqs = joinReqs.map((req) =>
				req.joinRequestId === joanReq.joinRequestId ? settled : req,
			);
			const added = memberRecord(person.joan, 'workspaceOperator', membership.joan);
			membersList = [...membersList, added];
			return { kind: 'answer', body: { result: 'decided', request: settled, membership: added } };
		}
		throw new Error('Unexpected ' + call);
	});
	activeStore = central.store;
	const firstMembersGate = holdFirstMembers;
	const firstJoinReqsGate = holdFirstJoinReqs;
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
					viewerPersonId: person.viewer,
					ports: central.ports,
					lookupAddMemberCandidate: async () => ({ kind: 'not-found' }),
				}),
			),
		),
	);
	await until(
		'workspace rendered',
		() => document.querySelector(`[data-workspace-row="${ws1}"]`) !== null,
	);

	// C3: hold initial reads, send workspaces notice with newer rows, release stale initial reads -> newer rows stay!
	await click('Members of Research');
	await until(
		'initial sheet reads sent',
		() =>
			central.sent.filter((c) => c.call === 'workspaceMembership').length === 1 &&
			central.sent.filter((c) => c.call === 'workspaceJoinRequest').length === 1,
	);
	membersList = [...researchMembers, adaMember];
	joinReqs = [joanReq, raeReq];
	await act(async () => central.notify(['workspaces']));
	await until(
		'live refresh showed newer member & join request',
		() =>
			memberRow(adaMember.membershipId) !== null &&
			document.querySelector(`[data-sb-join-request="${raeReq.joinRequestId}"]`) !== null,
	);
	firstMembersGate?.resolve();
	firstJoinReqsGate?.resolve();
	await act(async () => Promise.resolve());
	expect(memberRow(adaMember.membershipId)).not.toBeNull();
	expect(document.querySelector(`[data-sb-join-request="${raeReq.joinRequestId}"]`)).not.toBeNull();

	// V4/R7: idle open sheet sends 0 reads of its own.
	const flushTurns = async (turns = 12): Promise<void> => {
		if (turns <= 0) return;
		await act(async () => Promise.resolve());
		return flushTurns(turns - 1);
	};
	const idleMembers = central.sent.filter((c) => c.call === 'workspaceMembership').length;
	const idleJoins = central.sent.filter((c) => c.call === 'workspaceJoinRequest').length;
	await flushTurns();
	expect(central.sent.filter((c) => c.call === 'workspaceMembership').length).toBe(idleMembers);
	expect(central.sent.filter((c) => c.call === 'workspaceJoinRequest').length).toBe(idleJoins);

	// C7: track Add-member email DOM input + value + focus across live update.
	const emailInput = document.querySelector('[data-sb-workspace-members] input[type="email"]');
	if (!(emailInput instanceof HTMLInputElement)) throw new Error('Missing email input');
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
			emailInput,
			'unsent@example.invalid',
		);
		emailInput.dispatchEvent(new Event('input', { bubbles: true }));
		emailInput.focus();
	});

	// C4: hold live join-request refetch, commit local approval, release refetch -> BOTH local settled decision AND remote request show!
	holdNextJoinRefresh = Promise.withResolvers<void>();
	const refreshGate = holdNextJoinRefresh;
	await act(async () => central.notify(['workspaces']));
	await until('held refresh started', () => holdNextJoinRefresh === null);
	const joanRow = document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`);
	if (!(joanRow instanceof HTMLElement)) throw new Error('Missing joan row');
	await click('Approve', joanRow);
	await until(
		'local approval settled',
		() =>
			document
				.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`)
				?.getAttribute('data-sb-join-request-state') === 'approved',
	);
	refreshGate.resolve();
	await flushTurns();
	expect(
		document
			.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`)
			?.getAttribute('data-sb-join-request-state'),
	).toBe('approved');
	expect(document.querySelector(`[data-sb-join-request="${raeReq.joinRequestId}"]`)).not.toBeNull();
	expect(document.querySelector('[data-sb-workspace-members] input[type="email"]')).toBe(
		emailInput,
	);
	expect(emailInput.value).toBe('unsent@example.invalid');

	// C6/G3: centralFault on background refresh preserves loaded members & join requests.
	memberFault = 'centralFault';
	joinFault = 'centralFault';
	await act(async () => central.notify(['workspaces']));
	await flushTurns();
	expect(memberRow(adaMember.membershipId)).not.toBeNull();
	expect(document.querySelector(`[data-sb-join-request="${raeReq.joinRequestId}"]`)).not.toBeNull();
	memberFault = 'none';
	joinFault = 'none';

	// C6/G2 + V2/R4: authorityLapsed from a DIFFERENT call clears open sheet rows immediately, and reconnect recovers them!
	lapseOnOtherCall = true;
	await act(async () => {
		await central.store.sendOnce({
			call: 'lookupOrganizationWorkspace',
			body: { workspaceId: ws1 },
		});
	});
	await until(
		'cross-call authorityLapsed cleared open sheet rows',
		() =>
			memberRow(adaMember.membershipId) === null &&
			document.querySelector(`[data-sb-join-request="${raeReq.joinRequestId}"]`) === null,
	);
	lapseOnOtherCall = false;
	membersList = [...membersList, extraMember];
	await act(async () => central.reconnect());
	await until(
		'reconnect recovered open sheet rows',
		() =>
			memberRow(extraMember.membershipId) !== null &&
			document.querySelector(`[data-sb-join-request="${raeReq.joinRequestId}"]`) !== null,
	);

	// C8: close -> notice while closed (0 reads) -> reopen = 1 read each; close -> +16s -> reopen = 1 read each!
	await closeSheet();
	const mClosed = central.sent.filter((c) => c.call === 'workspaceMembership').length;
	const jClosed = central.sent.filter((c) => c.call === 'workspaceJoinRequest').length;
	await act(async () => central.notify(['workspaces']));
	await flushTurns();
	expect(central.sent.filter((c) => c.call === 'workspaceMembership').length).toBe(mClosed);
	expect(central.sent.filter((c) => c.call === 'workspaceJoinRequest').length).toBe(jClosed);

	await click('Members of Research');
	await until('reopened after notice', () => memberRow(extraMember.membershipId) !== null);
	await flushTurns();
	expect(central.sent.filter((c) => c.call === 'workspaceMembership').length).toBe(mClosed + 1);
	expect(central.sent.filter((c) => c.call === 'workspaceJoinRequest').length).toBe(jClosed + 1);

	await closeSheet();
	const spyNow = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_016_000);
	const m16s = central.sent.filter((c) => c.call === 'workspaceMembership').length;
	const j16s = central.sent.filter((c) => c.call === 'workspaceJoinRequest').length;
	await click('Members of Research');
	await until('reopened after 16s', () => memberRow(extraMember.membershipId) !== null);
	await flushTurns();
	expect(central.sent.filter((c) => c.call === 'workspaceMembership').length).toBe(m16s + 1);
	expect(central.sent.filter((c) => c.call === 'workspaceJoinRequest').length).toBe(j16s + 1);
	spyNow.mockRestore();

	// C6: direct notWorkspaceManager hides join requests; direct notMember closes non-owner sheet.
	joinFault = 'notWorkspaceManager';
	await act(async () => central.notify(['workspaces']));
	await until(
		'notWorkspaceManager hides join requests',
		() => document.querySelector('[data-sb-join-requests]') === null,
	);
	memberFault = 'notMember';
	await act(async () => central.notify(['workspaces']));
	await until(
		'notMember closes non-owner sheet',
		() => document.querySelector('[data-sb-workspace-members]') === null,
	);
});
