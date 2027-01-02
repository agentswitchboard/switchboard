// @vitest-environment jsdom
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
	memberRow,
	pendingJoinRequest,
	person,
	researchMembers,
	until,
	uuid7,
} from '../workspace-members-test-harness';

const ws1 = uuid7('31');
const joinSectionText = (): string =>
	document.querySelector('[data-sb-join-requests]')?.textContent ?? '';
const sheetText = (): string =>
	document.querySelector('[data-sb-workspace-members]')?.textContent ?? '';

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

it('B2 + C6: Join Requests and Members show visible refusal errors (never empty copy) on answered non-structural refusals and recover on workspaces notice', async () => {
	const joanReq = pendingJoinRequest(uuid7('f8'), person.joan);
	const memberA = researchMembers[0];
	if (!memberA) throw new Error('Missing memberA');
	let joinMode: 'ok' | 'notPermitted' | 'invalidCursor' = 'ok';
	let memberMode: 'ok' | 'notPermitted' = 'ok';

	const central = createLiveCentral(({ call, body }) => {
		if (call === 'readOrganizationChangeRecords') return { kind: 'answer', body: noRecords };
		if (call === 'listOrganizationWorkspaces')
			return {
				kind: 'answer',
				body: { workspaces: [workspaceEntry(ws1, 'Research')], next: null },
			};
		if (call === 'workspaceMembership' && body['operation'] === 'listMembers') {
			if (memberMode === 'notPermitted')
				return { kind: 'answer', body: { result: 'refused', reason: { kind: 'notPermitted' } } };
			return { kind: 'answer', body: { result: 'membersPage', members: [memberA], next: null } };
		}
		if (call === 'workspaceJoinRequest' && body['operation'] === 'listWorkspaceJoinRequests') {
			if (joinMode !== 'ok')
				return { kind: 'answer', body: { result: 'refused', reason: { kind: joinMode } } };
			return {
				kind: 'answer',
				body: { result: 'workspaceRequestsPage', requests: [joanReq], next: null },
			};
		}
		throw new Error('Unexpected ' + call);
	});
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
	await click('Members of Research');
	await until(
		'sheet loaded',
		() =>
			memberRow(memberA.membershipId) !== null &&
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) !== null,
	);

	// 1. Answered `notPermitted` on Join Requests -> shows refusal copy, NOT "No join requests.", recovers automatically on notice!
	joinMode = 'notPermitted';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Join Requests shows notPermitted refusal',
		() =>
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) === null &&
			joinSectionText().includes(
				"You don't have permission to request or decide workspace access.",
			),
	);
	expect(joinSectionText()).not.toContain('No join requests.');

	joinMode = 'ok';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Join Requests recovered after notPermitted',
		() =>
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) !== null &&
			!joinSectionText().includes(
				"You don't have permission to request or decide workspace access.",
			),
	);

	// 2. Answered `invalidCursor` on Join Requests -> shows refusal copy, NOT "No join requests.", recovers automatically on notice!
	joinMode = 'invalidCursor';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Join Requests shows invalidCursor refusal',
		() =>
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) === null &&
			joinSectionText().includes('The request list changed while it was loading. Open it again.'),
	);
	expect(joinSectionText()).not.toContain('No join requests.');

	joinMode = 'ok';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Join Requests recovered after invalidCursor',
		() =>
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) !== null &&
			!joinSectionText().includes('The request list changed while it was loading. Open it again.'),
	);

	// 3. Answered `notPermitted` on Members -> clears rows, shows refusal copy, recovers automatically on notice!
	memberMode = 'notPermitted';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Members shows notPermitted refusal',
		() =>
			memberRow(memberA.membershipId) === null &&
			sheetText().includes("You don't have permission to change this workspace's members."),
	);

	memberMode = 'ok';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Members recovered after notPermitted',
		() =>
			memberRow(memberA.membershipId) !== null &&
			!sheetText().includes("You don't have permission to change this workspace's members."),
	);
});
