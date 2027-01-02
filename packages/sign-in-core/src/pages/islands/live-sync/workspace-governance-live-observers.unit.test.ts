// @vitest-environment jsdom
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { OrganizationAdmin } from '../organization-admin';
import {
	createLiveCentral,
	firstOperationId,
	noRecords,
	organizationId,
	workspaceEntry,
} from '../organization-admin-test-harness';
import { PersonLinkStoreProvider, type PersonLinkStore } from '../person-link-store';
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
} from '../workspace-members-test-harness';
import {
	initialGovernanceSheetSyncState,
	isGovernanceObserverActive,
	reduceGovernanceSheetSyncState,
	targetPagesForGovernanceRefresh,
	type GovernanceSheetSyncEvent,
} from './workspace-governance-live-observers';

const ws1 = uuid7('21');
const oneWorkspaceAnswer = {
	kind: 'answer' as const,
	body: { workspaces: [workspaceEntry(ws1, 'Research')], next: null },
};
const joinRow = (id: string): Element | null =>
	document.querySelector(`[data-sb-join-request="${id}"]`);
const sentCount = (central: ReturnType<typeof createLiveCentral>, call: string): number =>
	central.sent.filter((entry) => entry.call === call).length;

let root: Root;
let activeStore: PersonLinkStore | null = null;
beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.stubGlobal('scrollTo', vi.fn());
	root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
	vi.restoreAllMocks();
	activeStore?.close();
	activeStore = null;
	await act(async () => root.unmount());
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

async function flushTurns(turns = 12): Promise<void> {
	if (turns <= 0) return;
	await act(async () => Promise.resolve());
	return flushTurns(turns - 1);
}

async function mountAdmin(central: ReturnType<typeof createLiveCentral>): Promise<void> {
	activeStore = central.store;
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
}

it('enforces GovernanceSheetSyncState invariants across 200 generated event sequences', () => {
	const kinds = [
		'open',
		'load-more-started',
		'load-more-failed',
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
				else {
					expect(state.loadedPages).toBeGreaterThanOrEqual(1);
					expect(targetPagesForGovernanceRefresh(state)).toBeGreaterThanOrEqual(state.loadedPages);
				}
			}
			cases += 1;
		},
		{ testCases: 200, derandomize: true, database: hegel.Database.disabled },
	);
	expect(cases).toBe(200);
});

it('covers C3, C4 (mid-refresh remote request), C6 (G2 cross-call eviction + reconnect + centralFault), C7, C8 (relative clock), and V4/R7 idle silence', async () => {
	let nowMs = 1_000_000;
	const spyNow = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
	const joanReq = pendingJoinRequest(uuid7('f1'), person.joan);
	const raeReq = pendingJoinRequest(uuid7('f2'), person.rae);
	const linusReq = pendingJoinRequest(uuid7('f3'), person.linus);
	const adaMember = memberRecord(person.rae, 'workspaceOperator', uuid7('77'));
	const extraMember = memberRecord(person.viewer, 'workspaceManager', uuid7('78'));
	const c4RemoteMember = memberRecord(person.linus, 'workspaceOperator', uuid7('79'));
	let membersList = [...researchMembers];
	let joinReqs = [joanReq];
	const gates: Record<'mFirst' | 'jFirst' | 'mNext' | 'jNext', PromiseWithResolvers<void> | null> =
		{
			mFirst: Promise.withResolvers<void>(),
			jFirst: Promise.withResolvers<void>(),
			mNext: null,
			jNext: null,
		};
	const waitGate = async (slot: keyof typeof gates): Promise<void> => {
		const gate = gates[slot];
		if (!gate) return;
		gates[slot] = null;
		await gate.promise;
	};
	let memberFault: 'none' | 'centralFault' | 'notMember' = 'none';
	let joinFault: 'none' | 'centralFault' | 'notWorkspaceManager' = 'none';
	let lapseOnOtherCall = false;

	const central = createLiveCentral(async ({ call, body }) => {
		if (call === 'lookupOrganizationWorkspace' && lapseOnOtherCall) {
			return { kind: 'refuse', reason: { kind: 'authorityLapsed', cause: 'expired' } };
		}
		if (call === 'readOrganizationChangeRecords') return { kind: 'answer', body: noRecords };
		if (call === 'listOrganizationWorkspaces') return oneWorkspaceAnswer;
		if (call === 'workspaceMembership' && body['operation'] === 'listMembers') {
			const snapshot = [...membersList];
			await waitGate(gates.mFirst ? 'mFirst' : 'mNext');
			if (memberFault === 'centralFault')
				return { kind: 'refuse', reason: { kind: 'centralFault' } };
			if (memberFault === 'notMember')
				return { kind: 'answer', body: { result: 'refused', reason: { kind: 'notMember' } } };
			return { kind: 'answer', body: { result: 'membersPage', members: snapshot, next: null } };
		}
		if (call === 'workspaceJoinRequest' && body['operation'] === 'listWorkspaceJoinRequests') {
			const snapshot = [...joinReqs];
			await waitGate(gates.jFirst ? 'jFirst' : 'jNext');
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
	const firstMembersGate = gates.mFirst;
	const firstJoinReqsGate = gates.jFirst;
	await mountAdmin(central);

	// C3: hold initial reads, send workspaces notice with newer rows, release stale initial reads -> newer rows stay!
	await click('Members of Research');
	await until(
		'initial sheet reads sent',
		() =>
			sentCount(central, 'workspaceMembership') === 1 &&
			sentCount(central, 'workspaceJoinRequest') === 1,
	);
	membersList = [...researchMembers, adaMember];
	joinReqs = [joanReq, raeReq];
	await act(async () => central.notify(['workspaces']));
	await until(
		'live refresh showed newer member & join request',
		() => memberRow(adaMember.membershipId) !== null && joinRow(raeReq.joinRequestId) !== null,
	);
	firstMembersGate?.resolve();
	firstJoinReqsGate?.resolve();
	await act(async () => Promise.resolve());
	expect(memberRow(adaMember.membershipId)).not.toBeNull();
	expect(joinRow(raeReq.joinRequestId)).not.toBeNull();

	// V4/R7: idle open sheet sends 0 reads of its own.
	const idleMembers = sentCount(central, 'workspaceMembership');
	const idleJoins = sentCount(central, 'workspaceJoinRequest');
	await flushTurns();
	expect(sentCount(central, 'workspaceMembership')).toBe(idleMembers);
	expect(sentCount(central, 'workspaceJoinRequest')).toBe(idleJoins);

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

	// C4 (T1): hold BOTH live Members & Join Requests refetches, add brand-new remote member & request + commit local approval, release refetches -> BOTH retry & show!
	const membersRefreshGate = (gates.mNext = Promise.withResolvers<void>());
	const refreshGate = (gates.jNext = Promise.withResolvers<void>());
	await act(async () => central.notify(['workspaces']));
	await until('held refreshes started', () => gates.mNext === null && gates.jNext === null);
	membersList = [...membersList, c4RemoteMember];
	joinReqs = [...joinReqs, linusReq];
	const joanRow = joinRow(joanReq.joinRequestId);
	if (!(joanRow instanceof HTMLElement)) throw new Error('Missing joan row');
	await click('Approve', joanRow);
	await until(
		'local approval settled',
		() =>
			joinRow(joanReq.joinRequestId)?.getAttribute('data-sb-join-request-state') === 'approved' &&
			memberRow(membership.joan) !== null,
	);
	membersRefreshGate.resolve();
	refreshGate.resolve();
	await until(
		'retried refreshes showed mid-refresh remote member & join request',
		() =>
			memberRow(c4RemoteMember.membershipId) !== null && joinRow(linusReq.joinRequestId) !== null,
	);
	expect(memberRow(membership.joan)).not.toBeNull();
	expect(joinRow(joanReq.joinRequestId)?.getAttribute('data-sb-join-request-state')).toBe(
		'approved',
	);
	expect(joinRow(raeReq.joinRequestId)).not.toBeNull();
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
	expect(joinRow(raeReq.joinRequestId)).not.toBeNull();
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
		() => memberRow(adaMember.membershipId) === null && joinRow(raeReq.joinRequestId) === null,
	);
	lapseOnOtherCall = false;
	membersList = [...membersList, extraMember];
	await act(async () => central.reconnect());
	await until(
		'reconnect recovered open sheet rows',
		() => memberRow(extraMember.membershipId) !== null && joinRow(raeReq.joinRequestId) !== null,
	);

	// C8: close -> notice while closed (0 reads) -> reopen = 1 read each; close -> +16s -> reopen = 1 read each!
	await closeSheet();
	const mClosed = sentCount(central, 'workspaceMembership');
	const jClosed = sentCount(central, 'workspaceJoinRequest');
	await act(async () => central.notify(['workspaces']));
	await flushTurns();
	expect(sentCount(central, 'workspaceMembership')).toBe(mClosed);
	expect(sentCount(central, 'workspaceJoinRequest')).toBe(jClosed);

	await click('Members of Research');
	await until('reopened after notice', () => memberRow(extraMember.membershipId) !== null);
	await flushTurns();
	expect(sentCount(central, 'workspaceMembership')).toBe(mClosed + 1);
	expect(sentCount(central, 'workspaceJoinRequest')).toBe(jClosed + 1);

	await closeSheet();
	nowMs += 16_000;
	const m16s = sentCount(central, 'workspaceMembership');
	const j16s = sentCount(central, 'workspaceJoinRequest');
	await click('Members of Research');
	await until('reopened after 16s', () => memberRow(extraMember.membershipId) !== null);
	await flushTurns();
	expect(sentCount(central, 'workspaceMembership')).toBe(m16s + 1);
	expect(sentCount(central, 'workspaceJoinRequest')).toBe(j16s + 1);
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

it('P1 (G3/C6): clears open Members and Join Requests on all 6 link-refused combinations and recovers on reconnect while centralFault keeps rows', async () => {
	type LinkRefusalKind =
		| 'none'
		| 'notPermitted'
		| 'authorityLapsed'
		| 'sessionProofNotAccepted'
		| 'centralFault';
	const makeRefusal = (
		kind: Exclude<LinkRefusalKind, 'none'>,
	):
		| { readonly kind: 'authorityLapsed'; readonly cause: 'expired' }
		| { readonly kind: 'notPermitted' | 'sessionProofNotAccepted' | 'centralFault' } =>
		kind === 'authorityLapsed' ? { kind, cause: 'expired' } : { kind };
	const joanReq = pendingJoinRequest(uuid7('e1'), person.joan);
	const memberA = researchMembers[0];
	if (!memberA) throw new Error('Missing memberA');
	let memberRefusal: LinkRefusalKind = 'none';
	let joinRefusal: LinkRefusalKind = 'none';
	let holdRefusedCall: PromiseWithResolvers<void> | null = null;
	let workspaceListCount = 0;

	const central = createLiveCentral(async ({ call, body }) => {
		if (call === 'readOrganizationChangeRecords') return { kind: 'answer', body: noRecords };
		if (call === 'listOrganizationWorkspaces') {
			workspaceListCount += 1;
			return oneWorkspaceAnswer;
		}
		if (call === 'workspaceMembership' && body['operation'] === 'listMembers') {
			if (memberRefusal !== 'none') {
				const kind = memberRefusal;
				if (holdRefusedCall) {
					const gate = holdRefusedCall;
					holdRefusedCall = null;
					await gate.promise;
				}
				return { kind: 'refuse', reason: makeRefusal(kind) };
			}
			return { kind: 'answer', body: { result: 'membersPage', members: [memberA], next: null } };
		}
		if (call === 'workspaceJoinRequest' && body['operation'] === 'listWorkspaceJoinRequests') {
			if (joinRefusal !== 'none') {
				const kind = joinRefusal;
				if (holdRefusedCall) {
					const gate = holdRefusedCall;
					holdRefusedCall = null;
					await gate.promise;
				}
				return { kind: 'refuse', reason: makeRefusal(kind) };
			}
			return {
				kind: 'answer',
				body: { result: 'workspaceRequestsPage', requests: [joanReq], next: null },
			};
		}
		throw new Error('Unexpected ' + call);
	});
	await mountAdmin(central);
	await click('Members of Research');
	await until(
		'sheet loaded',
		() => memberRow(memberA.membershipId) !== null && joinRow(joanReq.joinRequestId) !== null,
	);

	const reconnectLink = async (): Promise<void> => {
		if (central.store.getSnapshot().status === 'open') {
			await act(async () => central.reconnect());
			await flushTurns();
		}
		await act(async () => central.store.preconnect());
		await until('link reopened', () => central.store.getSnapshot().status === 'open');
	};
	const triggerSheetRefusal = async (setRefusal: () => void): Promise<void> => {
		const beforeWorkspaces = workspaceListCount;
		holdRefusedCall = Promise.withResolvers<void>();
		const gate = holdRefusedCall;
		setRefusal();
		await act(async () => central.notify(['workspaces']));
		await until(
			'overview settled while refused sheet read is in flight',
			() => workspaceListCount > beforeWorkspaces && holdRefusedCall === null,
		);
		gate.resolve();
	};
	const checkRefusal = async (
		target: 'members' | 'joins',
		kind: 'notPermitted' | 'authorityLapsed' | 'sessionProofNotAccepted',
	): Promise<void> => {
		const hasRow = (): boolean =>
			target === 'members'
				? memberRow(memberA.membershipId) !== null
				: joinRow(joanReq.joinRequestId) !== null;
		await triggerSheetRefusal(() => {
			if (target === 'members') memberRefusal = kind;
			else joinRefusal = kind;
		});
		await until(`${target} cleared on ${kind}`, () => !hasRow());
		await flushTurns();
		if (target === 'members') memberRefusal = 'none';
		else joinRefusal = 'none';
		await reconnectLink();
		await until(`${target} recovered after ${kind}`, hasRow);
	};
	await checkRefusal('members', 'notPermitted');
	await checkRefusal('joins', 'notPermitted');
	await checkRefusal('members', 'authorityLapsed');
	await checkRefusal('joins', 'authorityLapsed');
	await checkRefusal('members', 'sessionProofNotAccepted');
	await checkRefusal('joins', 'sessionProofNotAccepted');

	memberRefusal = 'centralFault';
	joinRefusal = 'centralFault';
	await act(async () => central.notify(['workspaces']));
	await flushTurns();
	expect(memberRow(memberA.membershipId)).not.toBeNull();
	expect(joinRow(joanReq.joinRequestId)).not.toBeNull();
});

it('P2 (R8): preserves page 2 loaded during an in-flight live refresh for both Members and Join Requests', async () => {
	const memberP1 = memberRecord(person.viewer, 'workspaceManager', uuid7('81'));
	const memberP2Stale = memberRecord(person.joan, 'workspaceOperator', uuid7('82'));
	const memberP2Fresh = memberRecord(person.grace, 'workspaceOperator', uuid7('83'));
	const joinP1 = pendingJoinRequest(uuid7('d1'), person.joan);
	const joinP2Stale = pendingJoinRequest(uuid7('d2'), person.rae);
	const joinP2Fresh = pendingJoinRequest(uuid7('d3'), person.linus);
	const memberCursor = { workspaceId: ws1, membershipId: memberP1.membershipId };
	const joinCursor = { workspaceId: ws1, joinRequestId: joinP1.joinRequestId };

	const gates: Record<'m1' | 'j1' | 'm2' | 'j2', PromiseWithResolvers<void> | null> = {
		m1: null,
		j1: null,
		m2: null,
		j2: null,
	};
	const waitGate = async (slot: keyof typeof gates): Promise<void> => {
		const gate = gates[slot];
		if (!gate) return;
		gates[slot] = null;
		await gate.promise;
	};
	let fresh = false;

	const central = createLiveCentral(async ({ call, body }) => {
		if (call === 'readOrganizationChangeRecords') return { kind: 'answer', body: noRecords };
		if (call === 'listOrganizationWorkspaces') return oneWorkspaceAnswer;
		const isPage2 = body['after'] !== null && body['after'] !== undefined;
		if (call === 'workspaceMembership' && body['operation'] === 'listMembers') {
			if (!isPage2) {
				await waitGate('m1');
				return {
					kind: 'answer',
					body: { result: 'membersPage', members: [memberP1], next: memberCursor },
				};
			}
			const row = fresh ? memberP2Fresh : memberP2Stale;
			await waitGate('m2');
			return { kind: 'answer', body: { result: 'membersPage', members: [row], next: null } };
		}
		if (call === 'workspaceJoinRequest' && body['operation'] === 'listWorkspaceJoinRequests') {
			if (!isPage2) {
				await waitGate('j1');
				return {
					kind: 'answer',
					body: { result: 'workspaceRequestsPage', requests: [joinP1], next: joinCursor },
				};
			}
			const row = fresh ? joinP2Fresh : joinP2Stale;
			await waitGate('j2');
			return {
				kind: 'answer',
				body: { result: 'workspaceRequestsPage', requests: [row], next: null },
			};
		}
		throw new Error('Unexpected ' + call);
	});
	await mountAdmin(central);

	// Sub-case A: Load more completes while live refresh page 1 is held -> refresh fetches page 2 too.
	await click('Members of Research');
	await until(
		'page 1 loaded',
		() => memberRow(memberP1.membershipId) !== null && joinRow(joinP1.joinRequestId) !== null,
	);
	const mGateA = (gates.m1 = Promise.withResolvers<void>());
	const jGateA = (gates.j1 = Promise.withResolvers<void>());
	await act(async () => central.notify(['workspaces']));
	await until('refresh page 1 in flight', () => gates.m1 === null && gates.j1 === null);
	await click('Load more');
	await click('Load more requests');
	await until(
		'page 2 rendered mid-refresh',
		() =>
			memberRow(memberP2Stale.membershipId) !== null && joinRow(joinP2Stale.joinRequestId) !== null,
	);
	fresh = true;
	mGateA.resolve();
	jGateA.resolve();
	await until(
		'refresh preserved page 2 with fresh rows',
		() =>
			memberRow(memberP2Fresh.membershipId) !== null && joinRow(joinP2Fresh.joinRequestId) !== null,
	);

	// Sub-case B: Load more is still in flight when refresh page 1 resolves -> refresh fetches both pages & stale page-2 never overwrites.
	await closeSheet();
	fresh = false;
	await click('Members of Research');
	await until(
		'reopened page 1',
		() => memberRow(memberP1.membershipId) !== null && joinRow(joinP1.joinRequestId) !== null,
	);
	const mGateB = (gates.m1 = Promise.withResolvers<void>());
	const jGateB = (gates.j1 = Promise.withResolvers<void>());
	await act(async () => central.notify(['workspaces']));
	await until('refresh B page 1 in flight', () => gates.m1 === null && gates.j1 === null);
	const staleM2 = (gates.m2 = Promise.withResolvers<void>());
	const staleJ2 = (gates.j2 = Promise.withResolvers<void>());
	await click('Load more');
	await click('Load more requests');
	await until('load-more page 2 in flight', () => gates.m2 === null && gates.j2 === null);
	fresh = true;
	mGateB.resolve();
	jGateB.resolve();
	await until(
		'refresh B loaded fresh page 2 while load-more still held',
		() =>
			memberRow(memberP2Fresh.membershipId) !== null && joinRow(joinP2Fresh.joinRequestId) !== null,
	);
	staleM2.resolve();
	staleJ2.resolve();
	await flushTurns();
	expect(memberRow(memberP2Fresh.membershipId)).not.toBeNull();
	expect(memberRow(memberP2Stale.membershipId)).toBeNull();
	expect(joinRow(joinP2Fresh.joinRequestId)).not.toBeNull();
	expect(joinRow(joinP2Stale.joinRequestId)).toBeNull();
});
