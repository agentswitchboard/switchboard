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
const pageStatusText = (): string => document.querySelector('#status')?.textContent ?? '';
const countOccurrences = (haystack: string, needle: string): number =>
	haystack.split(needle).length - 1;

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

	// 1. Answered `notPermitted` on Join Requests -> shows refusal copy ONCE (no duplicate alert), NOT "No join requests.", recovers automatically on notice and clears page `#status`!
	const joinNotPermitted = "You don't have permission to request or decide workspace access.";
	joinMode = 'notPermitted';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Join Requests shows notPermitted refusal',
		() =>
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) === null &&
			joinSectionText().includes(joinNotPermitted),
	);
	expect(joinSectionText()).not.toContain('No join requests.');
	expect(countOccurrences(joinSectionText(), joinNotPermitted)).toBe(1);
	expect(pageStatusText()).toBe(joinNotPermitted);

	joinMode = 'ok';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Join Requests recovered after notPermitted and cleared page status',
		() =>
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) !== null &&
			!joinSectionText().includes(joinNotPermitted) &&
			pageStatusText() === '',
	);

	// 2. Answered `invalidCursor` on Join Requests -> shows refusal copy ONCE, NOT "No join requests.", recovers automatically on notice and clears page `#status`!
	const joinInvalidCursor = 'The request list changed while it was loading. Open it again.';
	joinMode = 'invalidCursor';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Join Requests shows invalidCursor refusal',
		() =>
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) === null &&
			joinSectionText().includes(joinInvalidCursor),
	);
	expect(joinSectionText()).not.toContain('No join requests.');
	expect(countOccurrences(joinSectionText(), joinInvalidCursor)).toBe(1);
	expect(pageStatusText()).toBe(joinInvalidCursor);

	joinMode = 'ok';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Join Requests recovered after invalidCursor and cleared page status',
		() =>
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) !== null &&
			!joinSectionText().includes(joinInvalidCursor) &&
			pageStatusText() === '',
	);

	// 3. Answered `notPermitted` on Join Requests then Members -> both recover on notice -> page `#status` clears immediately and stays empty after closing the sheet!
	const memberNotPermitted = "You don't have permission to change this workspace's members.";
	joinMode = 'notPermitted';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Join Requests shows notPermitted before Members refusal',
		() =>
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) === null &&
			joinSectionText().includes(joinNotPermitted),
	);

	memberMode = 'notPermitted';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Members shows notPermitted refusal',
		() => memberRow(memberA.membershipId) === null && sheetText().includes(memberNotPermitted),
	);
	expect(pageStatusText()).toBe(memberNotPermitted);

	joinMode = 'ok';
	memberMode = 'ok';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Members and Join Requests both recovered and cleared page status',
		() =>
			memberRow(memberA.membershipId) !== null &&
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) !== null &&
			!sheetText().includes(memberNotPermitted) &&
			pageStatusText() === '',
	);

	await click('Close');
	await until(
		'members sheet closed',
		() => document.querySelector('[data-sb-workspace-members]') === null,
	);
	expect(pageStatusText()).toBe('');
});

it('F2-close: closing Members sheet while Join Requests or Members is refused clears Manage status, without clobbering action or structural notMember status', async () => {
	const joanReq = pendingJoinRequest(uuid7('f9'), person.joan);
	const memberA = researchMembers[0];
	if (!memberA) throw new Error('Missing memberA');
	let joinMode: 'ok' | 'notPermitted' = 'ok';
	let memberMode: 'ok' | 'notPermitted' | 'notMember' = 'ok';

	const central = createLiveCentral(({ call, body }) => {
		if (call === 'readOrganizationChangeRecords') return { kind: 'answer', body: noRecords };
		if (call === 'listOrganizationWorkspaces')
			return {
				kind: 'answer',
				body: { workspaces: [workspaceEntry(ws1, 'Research')], next: null },
			};
		if (call === 'workspaceMembership' && body['operation'] === 'listMembers') {
			if (memberMode !== 'ok')
				return { kind: 'answer', body: { result: 'refused', reason: { kind: memberMode } } };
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
		if (call === 'createOrganizationWorkspace')
			return { kind: 'refuse', reason: { kind: 'notPermitted' } };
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

	// 1. Join Requests live `notPermitted` -> close sheet while still refused -> Manage `#status` clears immediately and stays empty across recovery & reopen!
	const joinNotPermitted = "You don't have permission to request or decide workspace access.";
	await click('Members of Research');
	await until(
		'sheet loaded for Join Requests close-while-refused',
		() =>
			memberRow(memberA.membershipId) !== null &&
			document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) !== null,
	);
	joinMode = 'notPermitted';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Join Requests shows notPermitted on page status',
		() => pageStatusText() === joinNotPermitted && joinSectionText().includes(joinNotPermitted),
	);
	await click('Close');
	await until(
		'sheet closed while Join Requests refused',
		() => document.querySelector('[data-sb-workspace-members]') === null,
	);
	expect(pageStatusText()).toBe('');

	joinMode = 'ok';
	await act(async () => central.notify(['workspaces']));
	expect(pageStatusText()).toBe('');
	await click('Members of Research');
	await until(
		'reopened sheet loaded Join Requests cleanly',
		() => document.querySelector(`[data-sb-join-request="${joanReq.joinRequestId}"]`) !== null,
	);
	expect(pageStatusText()).toBe('');
	await click('Close');
	await until(
		'reopened sheet closed',
		() => document.querySelector('[data-sb-workspace-members]') === null,
	);
	expect(pageStatusText()).toBe('');

	// 2. Members live `notPermitted` -> close sheet while still refused -> Manage `#status` clears immediately and stays empty across recovery & reopen!
	const memberNotPermitted = "You don't have permission to change this workspace's members.";
	await click('Members of Research');
	await until(
		'sheet loaded for Members close-while-refused',
		() => memberRow(memberA.membershipId) !== null,
	);
	memberMode = 'notPermitted';
	await act(async () => central.notify(['workspaces']));
	await until(
		'Members shows notPermitted on page status',
		() => pageStatusText() === memberNotPermitted && sheetText().includes(memberNotPermitted),
	);
	await click('Close');
	await until(
		'sheet closed while Members refused',
		() => document.querySelector('[data-sb-workspace-members]') === null,
	);
	expect(pageStatusText()).toBe('');

	memberMode = 'ok';
	await act(async () => central.notify(['workspaces']));
	await click('Members of Research');
	await until(
		'reopened sheet loaded Members cleanly',
		() => memberRow(memberA.membershipId) !== null,
	);
	expect(pageStatusText()).toBe('');
	await click('Close');
	await until(
		'sheet closed after Members recovery',
		() => document.querySelector('[data-sb-workspace-members]') === null,
	);
	expect(pageStatusText()).toBe('');

	// 3a. Negative control: unrelated Manage action status (refused create) is NOT cleared by opening/closing the sheet.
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
	await until('create action status shown', () => pageStatusText().length > 0);
	const actionStatus = pageStatusText();
	await click('Cancel');
	await click('Members of Research');
	await until(
		'sheet opened with action status present',
		() => memberRow(memberA.membershipId) !== null,
	);
	await click('Close');
	await until(
		'sheet closed with action status preserved',
		() => document.querySelector('[data-sb-workspace-members]') === null,
	);
	expect(pageStatusText()).toBe(actionStatus);

	// 3b. Negative control: structural `notMember` refusal closes the non-owner sheet and KEEPS its structural status banner.
	await click('Members of Research');
	await until(
		'sheet opened before structural notMember',
		() => memberRow(memberA.membershipId) !== null,
	);
	memberMode = 'notMember';
	await act(async () => central.notify(['workspaces']));
	await until(
		'structural notMember closed sheet and kept status banner',
		() =>
			document.querySelector('[data-sb-workspace-members]') === null &&
			pageStatusText().includes('not a member'),
	);
});
