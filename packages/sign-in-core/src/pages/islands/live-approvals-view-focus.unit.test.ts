/// <reference lib="es2024.promise" />
// @vitest-environment jsdom
import * as approvals from '@agent-collaboration/switchboard-auth-ui/approval-workbench';
import { notifyManager, defaultScheduler } from '@tanstack/react-query';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionJoinApprovalPort } from '#sign-in-core/pages/islands/focused-approval-panel';
import { LiveApprovalsView } from '#sign-in-core/pages/islands/live-approvals-view';
import {
	noPortalApprovals,
	organizationId,
	scriptedCentral,
	type ScriptedReply,
	type SentCall,
} from '#sign-in-core/pages/islands/organization-admin-test-harness';
import { click, until, uuid7 } from '#sign-in-core/pages/islands/workspace-members-test-harness';
import {
	admissionApproval,
	approvedAdmission,
	createSessionApproval,
} from '#sign-in-core/person-link/session-approvals-test-fixtures';

import * as focusPanel from './focused-approval-panel';

let root: Root;

beforeEach(() => {
	notifyManager.setScheduler(queueMicrotask);
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	document.body.replaceChildren();
	const container = document.createElement('div');
	document.body.append(container);
	root = createRoot(container);
});

afterEach(async () => {
	await React.act(async (): Promise<void> => {
		root.unmount();
	});
	notifyManager.setScheduler(defaultScheduler);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const focusedId = uuid7('e1');
/** The agent session that raised the focused request (central's `CentralSessionId`). */
const agentSessionId = uuid7('e2');
const raisedAt = '2026-12-06T10:00:00Z';
const deadline = '2026-12-06T10:05:00Z';

/** Central's view of the focused provider approval: waiting, or ended by a timeout. */
function providerApproval(state: 'waiting' | 'timedOut'): unknown {
	return {
		kind: 'providerApproval',
		requestId: focusedId,
		sessionId: agentSessionId,
		offer: {
			title: 'Run command',
			description: null,
			subject: null,
			options: [{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } }],
		},
		state:
			state === 'waiting'
				? { kind: 'waiting', status: 'pending' }
				: {
						kind: 'ended',
						ending: { kind: 'standing', ending: { kind: 'timedOut' } },
						endedAt: '2026-12-06T10:01:00Z',
						delivery: { kind: 'owed' },
					},
		window: { raisedAt, deadline },
	};
}

function listedPage(listed: boolean): unknown {
	return {
		kind: 'page',
		items: listed ? [providerApproval('waiting')] : [],
		next: null,
	};
}

/** The listing can carry a stale waiting view even after a direct read. */
function inboxCentral(props: {
	readonly listing: 'with-focused' | 'without-focused' | 'unavailable';
	readonly directRead: unknown;
	readonly sessionListing?: ScriptedReply | (() => ScriptedReply);
}): ReturnType<typeof scriptedCentral> {
	return scriptedCentral({
		reply: (sent: SentCall): ScriptedReply => {
			if (sent.call === 'listOrganizationWorkspaces')
				return { kind: 'answer', body: { workspaces: [], next: null } };
			if (sent.call === 'listOrganizationMachines')
				return { kind: 'answer', body: { machines: [], next: null } };
			if (sent.call === 'mcpPerson') return noPortalApprovals(sent);
			if (sent.call === 'personSessionApproval') {
				if (sent.body['operation'] === 'readSessionApproval') return missing;
				if (typeof props.sessionListing === 'function') return props.sessionListing();
				return (
					props.sessionListing ?? {
						kind: 'answer',
						body: { result: 'refused', reason: { kind: 'notPermitted' } },
					}
				);
			}
			if (sent.call === 'listPersonApprovals') {
				if (props.listing === 'unavailable')
					return { kind: 'refuse', reason: { kind: 'centralFault' } };
				return {
					kind: 'answer',
					body: listedPage(props.listing === 'with-focused' && sent.body['filter'] === 'waiting'),
				};
			}
			if (sent.call !== 'readPersonApproval') throw new Error(`Unexpected ${sent.call}`);
			return { kind: 'answer', body: props.directRead };
		},
	});
}

async function renderInbox(
	central: ReturnType<typeof scriptedCentral>,
	sessionJoinApprovalPort?: SessionJoinApprovalPort,
	focusedApprovalId: string = focusedId,
): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(
			React.createElement(LiveApprovalsView, {
				organizationId,
				organizationName: 'research',
				personLink: central.ports,
				pendingLogins: [],
				focusedApprovalId,
				sessionApprovalFactors: { verifySecondFactor: central.ports.verifySecondFactor },
				now: (): number => Date.parse(raisedAt),
				...(sessionJoinApprovalPort === undefined ? {} : { sessionJoinApprovalPort }),
			}),
		);
	});
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
}

function focusKind(): string | null | undefined {
	return document
		.querySelector('[data-sb-focused-approval]')
		?.getAttribute('data-sb-focused-approval');
}

function focusSettled(): boolean {
	const kind = focusKind();
	return kind !== undefined && kind !== null && kind !== 'loading';
}

function focusedCards(): Element[] {
	return Array.from(document.querySelectorAll(`[data-sb-approval-card="${focusedId}"]`));
}

const focusedRecord = {
	...admissionApproval,
	approvalId: focusedId,
	expiresAt: '2026-12-06T10:07:23.456Z',
};
const terminalRecord = { ...approvedAdmission, approvalId: focusedId };
const unavailable: ScriptedReply = { kind: 'refuse', reason: { kind: 'centralFault' } };
const missing: ScriptedReply = {
	kind: 'answer',
	body: { result: 'refused', reason: { kind: 'approvalNotFound' } },
};
const found: ScriptedReply = {
	kind: 'answer',
	body: { result: 'approval', approval: focusedRecord },
};
const emptyPage: ScriptedReply = {
	kind: 'answer',
	body: { result: 'page', approvals: [], next: null },
};
function sessionCentral(
	reply: (sent: SentCall) => ScriptedReply,
	holdReply?: (sent: SentCall) => Promise<void> | undefined,
): ReturnType<typeof scriptedCentral> {
	return scriptedCentral({
		reply: (sent) => {
			if (sent.call === 'readPersonApproval')
				return { kind: 'answer', body: { kind: 'notVisible' } };
			if (sent.call === 'listPersonApprovals') return { kind: 'answer', body: listedPage(false) };
			if (sent.call === 'listOrganizationWorkspaces')
				return { kind: 'answer', body: { workspaces: [], next: null } };
			if (sent.call === 'listOrganizationMachines')
				return { kind: 'answer', body: { machines: [], next: null } };
			if (sent.call === 'mcpPerson') return noPortalApprovals(sent);
			return reply(sent);
		},
		...(holdReply === undefined ? {} : { holdReply }),
	});
}
function sessionOperations(central: ReturnType<typeof scriptedCentral>): readonly unknown[] {
	return central.sent
		.filter((sent) => sent.call === 'personSessionApproval')
		.map(({ body }) => body['operation']);
}
const readOp = 'readSessionApproval';
const listOp = 'listMyMachineSessionApprovals';

/** Every page offers another cursor. Only an explicit Load more may go beyond page ten. */
function advancingSessionPage(page: number): ScriptedReply {
	const approvalId = uuid7(String(page));
	return {
		kind: 'answer',
		body: {
			result: 'page',
			approvals: [{ ...admissionApproval, approvalId }],
			next: { ownerPersonId: admissionApproval.ownerPersonId, approvalId },
		},
	};
}
const ordinaryBatch = Array.from({ length: 10 }, () => listOp);

describe('LiveApprovalsView: the focused panel never waits on the inbox', () => {
	it('shows the direct session card and exact deadline before the list answers and after it fails', async () => {
		const held = Promise.withResolvers<void>();
		const panel = vi.spyOn(approvals, 'ApprovalsWorkbenchPanel');
		const central = sessionCentral(
			({ body }) => (body['operation'] === readOp ? found : unavailable),
			({ body }) => (body['operation'] === listOp ? held.promise : undefined),
		);
		await renderInbox(central);
		expect(sessionOperations(central)).toEqual([readOp, listOp]);
		expect(focusKind()).toBe('live');
		expect(panel.mock.calls.at(-1)?.[0].deadlineMsByRequestId?.get(focusedId)).toBe(
			Date.parse('2026-12-06T10:07:23.456Z'),
		);
		expect(focusedCards()).toHaveLength(1);
		await React.act(async () => {
			held.resolve();
		});
		expect(document.body.textContent).toContain('Session approvals are unavailable');
		expect(focusKind()).toBe('live');
		expect(sessionOperations(central)).toEqual([readOp, listOp]);
		expect(focusedCards()).toHaveLength(1);
		expect(document.querySelector('[data-sb-approval-card]')).toBe(focusedCards()[0]);
		expect(document.querySelector('[data-approval-row]')?.getAttribute('data-approval-row')).toBe(
			focusedId,
		);
		expect(document.querySelector('[data-approval-row]')?.getAttribute('aria-pressed')).toBe(
			'true',
		);
		expect(
			focusedCards()[0]
				?.closest('[data-approvals-card-item]')
				?.getAttribute('data-approvals-card-selected'),
		).toBe('true');
	});

	it('retries an unanswered session read independently of a settled empty listing', async () => {
		let reads = 0;
		const central = sessionCentral(({ body }) =>
			body['operation'] === readOp ? (++reads === 1 ? unavailable : found) : emptyPage,
		);
		await renderInbox(central);
		expect(focusKind()).toBe('unavailable');
		expect(document.querySelector('[data-sb-focused-approval-unavailable]')?.textContent).toContain(
			"couldn't be read",
		);
		await click('Try again');
		expect(sessionOperations(central)).toEqual([readOp, listOp, readOp]);
		expect(focusKind()).toBe('live');
		expect(focusedCards()).toHaveLength(1);
	});

	it('keeps pagination usable when a retry queues behind a held listing and returns a stale pending record', async () => {
		const held = Promise.withResolvers<void>();
		const retry = Promise.withResolvers<void>();
		let pages = 0;
		let reads = 0;
		const central = sessionCentral(
			({ body }) => {
				if (body['operation'] === readOp) return ++reads === 1 ? unavailable : found;
				pages++;
				if (pages === 11)
					return {
						kind: 'answer',
						body: { result: 'page', approvals: [createSessionApproval], next: null },
					};
				return {
					kind: 'answer',
					body: {
						result: 'page',
						approvals: pages === 1 ? [terminalRecord] : [],
						next: {
							ownerPersonId: admissionApproval.ownerPersonId,
							approvalId: uuid7(String(200 + pages)),
						},
					},
				};
			},
			({ body }) => {
				if (body['operation'] === listOp && pages === 10) return held.promise;
				return body['operation'] === readOp && reads === 2 ? retry.promise : undefined;
			},
		);
		await renderInbox(central);
		expect(focusKind()).toBe('unavailable');
		await click('Try again');
		expect(focusKind()).toBe('loading');
		expect(pages).toBe(10);
		await React.act(async () => {
			held.resolve();
		});
		expect(reads).toBe(2);
		expect(focusedCards()[0]?.getAttribute('data-sb-approval-status')).toBe('approved');
		await React.act(async () => {
			retry.resolve();
		});
		expect(pages).toBe(10);
		expect(focusedCards()[0]?.getAttribute('data-sb-approval-status')).toBe('approved');
		await click('Load more session approvals');
		expect(pages).toBe(11);
		expect(
			document.querySelector(`[data-sb-approval-card="${createSessionApproval.approvalId}"]`),
		).not.toBeNull();
		expect(focusedCards()).toHaveLength(1);
		expect(focusedCards()[0]?.getAttribute('data-sb-approval-status')).toBe('approved');
	});

	it('does not cancel an in-flight Load more when retrying the focus', async () => {
		const held = Promise.withResolvers<void>();
		let pages = 0;
		let reads = 0;
		const central = sessionCentral(
			({ body }) => {
				if (body['operation'] === readOp) return ++reads === 1 ? unavailable : found;
				pages++;
				return pages === 11
					? {
							kind: 'answer',
							body: { result: 'page', approvals: [createSessionApproval], next: null },
						}
					: advancingSessionPage(pages);
			},
			({ body }) => (body['operation'] === listOp && pages === 11 ? held.promise : undefined),
		);
		await renderInbox(central);
		expect(focusKind()).toBe('unavailable');
		await click('Load more session approvals');
		expect(pages).toBe(11);
		await click('Try again');
		expect(focusKind()).toBe('loading');
		await React.act(async () => {
			held.resolve();
		});
		expect(sessionOperations(central)).toEqual([readOp, ...ordinaryBatch, listOp, readOp]);
		expect(focusKind()).toBe('live');
		expect(
			document.querySelector(`[data-sb-approval-card="${createSessionApproval.approvalId}"]`),
		).not.toBeNull();
		expect(document.body.textContent).not.toContain('Loading more…');
	});

	it('retains a focused-only card and confirmation during a fresh read and a transient failure', async () => {
		const held = Promise.withResolvers<void>();
		let reads = 0;
		const central = sessionCentral(
			({ body }) => {
				if (body['operation'] === listOp) return emptyPage;
				if (body['operation'] === readOp) return ++reads === 1 ? found : unavailable;
				return {
					kind: 'answer',
					body: { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } },
				};
			},
			({ body }) => (body['operation'] === readOp && reads === 2 ? held.promise : undefined),
		);
		await renderInbox(central);
		const card = focusedCards()[0];
		await click('Approve admission');
		const dialog = document.querySelector('[data-sb-step-up-dialog]');
		const description = 'Confirm approving session admission in production-ops.';
		expect(dialog?.textContent).toContain(description);
		await click('Refresh');
		expect(sessionOperations(central).slice(0, 3)).toEqual([
			readOp,
			listOp,
			'decideSessionApproval',
		]);
		expect(
			sessionOperations(central)
				.slice(3)
				.toSorted((a, b) => String(a).localeCompare(String(b))),
		).toEqual([listOp, readOp]);
		expect(focusedCards()[0]).toBe(card);
		expect(focusKind()).toBe('live');
		expect(document.querySelector('[aria-label="Loading approval"]')).toBeNull();
		expect(document.querySelector('[data-sb-step-up-dialog]')?.textContent).toContain(description);
		await React.act(async () => {
			held.resolve();
		});
		expect(focusedCards()[0]).toBe(card);
		expect(focusKind()).toBe('live');
		expect(sessionOperations(central)).toHaveLength(5);
	});

	it('drops a retry superseded by Refresh on the same link before the fresh read arrives', async () => {
		const retry = Promise.withResolvers<void>();
		const fresh = Promise.withResolvers<void>();
		let reads = 0;
		const central = sessionCentral(
			({ body }) => {
				if (body['operation'] === listOp) return emptyPage;
				reads++;
				return reads === 1 ? unavailable : reads === 2 ? found : missing;
			},
			({ body }) =>
				body['operation'] !== readOp
					? undefined
					: reads === 2
						? retry.promise
						: reads === 3
							? fresh.promise
							: undefined,
		);
		await renderInbox(central);
		await click('Try again');
		expect(reads).toBe(2);
		await click('Refresh');
		await React.act(async () => {
			retry.resolve();
		});
		expect(central.linksOpened()).toBe(1);
		expect(reads).toBe(3);
		expect(focusKind()).toBe('loading');
		expect(focusedCards()).toHaveLength(0);
		await React.act(async () => {
			fresh.resolve();
		});
		expect(focusKind()).toBe('not-visible');
		expect(focusedCards()).toHaveLength(0);
	});

	it('ignores a late retry after switching focus and never renders absent while the new ID loads', async () => {
		const retry = Promise.withResolvers<void>();
		const newRead = Promise.withResolvers<void>();
		const panel = vi.spyOn(focusPanel, 'FocusedApprovalPanel');
		const otherId = createSessionApproval.approvalId;
		let reads = 0;
		const central = sessionCentral(
			({ body }) => {
				if (body['operation'] === listOp) return emptyPage;
				if (body['approvalId'] === otherId)
					return { kind: 'answer', body: { result: 'approval', approval: createSessionApproval } };
				return ++reads === 1 ? unavailable : found;
			},
			({ body }) =>
				body['approvalId'] === otherId
					? newRead.promise
					: body['operation'] === readOp && reads === 2
						? retry.promise
						: undefined,
		);
		await renderInbox(central);
		await click('Try again');
		expect(reads).toBe(2);
		panel.mockClear();
		await renderInbox(central, undefined, otherId);
		expect(focusKind()).toBe('loading');
		expect(panel).toHaveBeenCalled();
		expect(panel.mock.calls.map(([props]) => props.sessionActionFocus)).not.toContain('absent');
		await React.act(async () => {
			newRead.resolve();
		});
		expect(focusKind()).toBe('live');
		await React.act(async () => {
			retry.resolve();
		});
		expect(focusKind()).toBe('live');
		expect(focusedCards()).toHaveLength(0);
		expect(document.querySelector(`[data-sb-approval-card="${otherId}"]`)).not.toBeNull();
	});

	it('shows loading from the first render when switching away from a settled missing approval', async () => {
		const newRead = Promise.withResolvers<void>();
		const otherId = createSessionApproval.approvalId;
		const panel = vi.spyOn(focusPanel, 'FocusedApprovalPanel');
		const central = sessionCentral(
			({ body }) => {
				if (body['operation'] === listOp) return emptyPage;
				if (body['approvalId'] === focusedId) return missing;
				return { kind: 'answer', body: { result: 'approval', approval: createSessionApproval } };
			},
			({ body }) => (body['approvalId'] === otherId ? newRead.promise : undefined),
		);
		await renderInbox(central);
		expect(sessionOperations(central)).toEqual([readOp, listOp]);
		expect(focusKind()).toBe('not-visible');

		panel.mockClear();
		await renderInbox(central, undefined, otherId);
		expect(panel).toHaveBeenCalled();
		const states = panel.mock.calls.map(([props]) => props.sessionActionFocus);
		expect(states).toContain('loading');
		expect(states).not.toContain('absent');
		expect(states).not.toContain('unavailable');
		expect(focusKind()).toBe('loading');

		await React.act(async () => {
			newRead.resolve();
		});
		expect(focusKind()).toBe('live');
		expect(document.querySelector(`[data-sb-approval-card="${otherId}"]`)).not.toBeNull();
	});

	it('keeps the decision on a focused-only approval when Refresh returns the pending snapshot', async () => {
		let pages = 0;
		const central = sessionCentral(({ body }) => {
			if (body['operation'] === readOp) return found;
			if (body['operation'] === listOp) return advancingSessionPage(++pages);
			return { kind: 'answer', body: { result: 'decided', approval: terminalRecord } };
		});
		await renderInbox(central);
		await click('Approve admission');
		expect(focusedCards()[0]?.getAttribute('data-sb-approval-status')).toBe('approved');
		await click('Refresh');
		expect(sessionOperations(central)).toEqual([
			readOp,
			...ordinaryBatch,
			'decideSessionApproval',
			readOp,
			...ordinaryBatch,
		]);
		expect(focusedCards()[0]?.getAttribute('data-sb-approval-status')).toBe('approved');
	});

	it.each([
		missing,
		{
			kind: 'answer',
			body: { result: 'refused', reason: { kind: 'notMember' } },
		} satisfies ScriptedReply,
	])('suppresses a stale listed session after direct refusal %#', async (refused) => {
		const central = sessionCentral(({ body }) =>
			body['operation'] === readOp
				? refused
				: { kind: 'answer', body: { result: 'page', approvals: [focusedRecord], next: null } },
		);
		await renderInbox(central);
		expect(focusKind()).toBe('not-visible');
		expect(focusedCards()).toHaveLength(0);
		expect(document.body.textContent).not.toContain(focusedRecord.workspaceName);
	});

	it('shows a durable session_join approval while the inbox listing is still held', async (): Promise<void> => {
		const heldListing = Promise.withResolvers<undefined>();
		const central = scriptedCentral({
			reply: (sent: SentCall): ScriptedReply => {
				if (sent.call === 'listOrganizationWorkspaces')
					return { kind: 'answer', body: { workspaces: [], next: null } };
				if (sent.call === 'listOrganizationMachines')
					return { kind: 'answer', body: { machines: [], next: null } };
				if (sent.call === 'personSessionApproval')
					return { kind: 'answer', body: { result: 'refused', reason: { kind: 'notPermitted' } } };
				if (sent.call === 'mcpPerson') return noPortalApprovals(sent);
				if (sent.call !== 'listPersonApprovals') throw new Error(`Unexpected ${sent.call}`);
				return { kind: 'answer', body: listedPage(false) };
			},
			holdReply: (sent) => (sent.call === 'listPersonApprovals' ? heldListing.promise : undefined),
		});
		const sessionJoinApprovalPort: SessionJoinApprovalPort = {
			readSessionJoinApproval: async (requestId) => ({
				kind: 'found',
				approval: {
					requestId,
					status: 'waiting',
					expiresLabel: 'Expires in 9m',
					harness: 'claude-code',
					sessionId: 'session-7f3a',
					machineLabel: 'build-runner-02',
					workspaceName: 'research',
					workspaceId: uuid7('c1'),
				},
			}),
			decideSessionJoinApproval: async () => ({ kind: 'unavailable' }),
		};
		await renderInbox(central, sessionJoinApprovalPort);
		await until(
			'the durable card',
			() => document.querySelector('[data-sb-approval-kind="sessionJoin"]') !== null,
		);

		// The inbox is still loading underneath: the card did not wait for it.
		expect(document.querySelector('[aria-label="Loading approvals"]')).not.toBeNull();
		expect(
			document
				.querySelector('[data-sb-approval-kind="sessionJoin"]')
				?.getAttribute('data-sb-approval-card'),
		).toBe(focusedId);
	});
});

describe('LiveApprovalsView: the focused request follows its direct read (D118)', () => {
	it('stops pointing at the list once a decision finds the focused request gone', async (): Promise<void> => {
		let reads = 0;
		const central = scriptedCentral({
			reply: (sent: SentCall): ScriptedReply => {
				if (sent.call === 'listOrganizationWorkspaces')
					return { kind: 'answer', body: { workspaces: [], next: null } };
				if (sent.call === 'listOrganizationMachines')
					return { kind: 'answer', body: { machines: [], next: null } };
				if (sent.call === 'personSessionApproval')
					return { kind: 'answer', body: { result: 'refused', reason: { kind: 'notPermitted' } } };
				if (sent.call === 'listPersonApprovals')
					return { kind: 'answer', body: listedPage(sent.body['filter'] === 'waiting') };
				if (sent.call === 'decidePersonApproval')
					return { kind: 'answer', body: { kind: 'notVisible' } };
				if (sent.call === 'mcpPerson') return noPortalApprovals(sent);
				if (sent.call !== 'readPersonApproval') throw new Error(`Unexpected ${sent.call}`);
				reads += 1;
				// Only the panel and the post-decision read request the individual view.
				return {
					kind: 'answer',
					body:
						reads === 1
							? { kind: 'request', view: providerApproval('waiting') }
							: { kind: 'notVisible' },
				};
			},
		});
		await renderInbox(central);
		await until(
			'focused live',
			() =>
				document
					.querySelector('[data-sb-focused-approval]')
					?.getAttribute('data-sb-focused-approval') === 'live',
		);
		await until('the card', () => focusedCards().length === 1);

		const allow = focusedCards()[0]?.querySelector<HTMLButtonElement>(
			'button[aria-keyshortcuts="1"]',
		);
		if (allow === null || allow === undefined) throw new Error('Missing Allow');
		await React.act(async (): Promise<void> => {
			allow.click();
		});
		await until('the row gone', () => focusedCards().length === 0);
		await until(
			'the panel says not visible',
			() =>
				document
					.querySelector('[data-sb-focused-approval]')
					?.getAttribute('data-sb-focused-approval') === 'not-visible',
		);

		expect(document.querySelector('[data-sb-focused-approval="live"]')).toBeNull();
		expect(document.body.textContent).not.toContain(
			'This approval is shown first in the list below.',
		);
		expect(document.querySelector('[data-sb-approval-unavailable]')).not.toBeNull();
	});

	it('shows a focused request the listing did not include', async (): Promise<void> => {
		let pages = 0;
		const central = inboxCentral({
			sessionListing: () => advancingSessionPage(++pages),
			listing: 'without-focused',
			directRead: { kind: 'request', view: providerApproval('waiting') },
		});
		await renderInbox(central);
		expect(sessionOperations(central)).toEqual([readOp, ...ordinaryBatch]);
		expect(central.sent.filter(({ call }) => call === 'readPersonApproval')).toHaveLength(1);
		await until('focused', focusSettled);

		expect(focusedCards()).toHaveLength(1);
		expect(focusedCards()[0]?.getAttribute('data-sb-approval-status')).toBe('waiting');
		expect(
			document
				.querySelector('[data-sb-focused-approval]')
				?.getAttribute('data-sb-focused-approval'),
		).toBe('live');
	});

	it('lets a newer ended read replace a stale waiting listing row', async (): Promise<void> => {
		await renderInbox(
			inboxCentral({
				listing: 'with-focused',
				directRead: { kind: 'request', view: providerApproval('timedOut') },
			}),
		);
		await until('focused', focusSettled);
		await until('the direct read applied', () =>
			focusedCards().every((card) => card.getAttribute('data-sb-approval-status') !== 'waiting'),
		);

		expect(focusedCards()).toHaveLength(1);
		expect(focusedCards()[0]?.getAttribute('data-sb-approval-status')).toBe('timedOut');
	});

	it('removes a stale listing row when the direct read says not visible', async (): Promise<void> => {
		await renderInbox(
			inboxCentral({ listing: 'with-focused', directRead: { kind: 'notVisible' } }),
		);
		await until('focused', focusSettled);
		await until('the stale row removed', () => focusedCards().length === 0);

		expect(document.querySelector('[data-sb-approval-unavailable]')).not.toBeNull();
		expect(document.body.textContent).not.toContain('Run command');
	});

	it.each([
		{
			name: 'notPermitted',
			reply: { kind: 'answer', body: { result: 'refused', reason: { kind: 'notPermitted' } } },
		},
		{
			name: 'unavailable',
			reply: { kind: 'refuse', reason: { kind: 'centralFault' } },
		},
		{
			name: 'empty',
			reply: { kind: 'answer', body: { result: 'page', approvals: [], next: null } },
		},
	] satisfies readonly { readonly name: string; readonly reply: ScriptedReply }[])(
		'shows the neutral not-found state for an unknown ID when the session listing is $name',
		async ({ reply }): Promise<void> => {
			await renderInbox(
				inboxCentral({
					listing: 'without-focused',
					directRead: { kind: 'notVisible' },
					sessionListing: reply,
				}),
			);
			await until('focused', focusSettled);

			const focus = document.querySelector('[data-sb-focused-approval]');
			expect(focus?.getAttribute('data-sb-focused-approval')).toBe('not-visible');
			expect(focus?.textContent).toContain('Request not found or no longer visible');
			expect(focus?.textContent).not.toContain(focusedId);
			expect(focusedCards()).toHaveLength(0);
		},
	);

	it.each(['timedOut', 'notVisible'] as const)(
		'reads the focused request again on Refresh, showing it %s once central moved on',
		async (later): Promise<void> => {
			let movedOn = false;
			const central = scriptedCentral({
				reply: (sent: SentCall): ScriptedReply => {
					if (sent.call === 'listOrganizationWorkspaces')
						return { kind: 'answer', body: { workspaces: [], next: null } };
					if (sent.call === 'listOrganizationMachines')
						return { kind: 'answer', body: { machines: [], next: null } };
					if (sent.call === 'personSessionApproval')
						return {
							kind: 'answer',
							body: { result: 'refused', reason: { kind: 'notPermitted' } },
						};
					if (sent.call === 'listPersonApprovals') {
						const listed = !movedOn && sent.body['filter'] === 'waiting';
						return { kind: 'answer', body: listedPage(listed) };
					}
					if (sent.call === 'mcpPerson') return noPortalApprovals(sent);
					if (sent.call !== 'readPersonApproval') throw new Error(`Unexpected ${sent.call}`);
					if (!movedOn)
						return { kind: 'answer', body: { kind: 'request', view: providerApproval('waiting') } };
					return {
						kind: 'answer',
						body:
							later === 'timedOut'
								? { kind: 'request', view: providerApproval('timedOut') }
								: { kind: 'notVisible' },
					};
				},
			});
			await renderInbox(central);
			await until('focused', focusSettled);
			await until(
				'waiting at first',
				() => focusedCards()[0]?.getAttribute('data-sb-approval-status') === 'waiting',
			);

			movedOn = true;
			await click('Refresh');
			await until('the refreshed read applied', () =>
				later === 'timedOut'
					? focusedCards()[0]?.getAttribute('data-sb-approval-status') === 'timedOut'
					: focusedCards().length === 0,
			);

			if (later === 'timedOut') {
				expect(focusedCards()).toHaveLength(1);
				expect(focusedCards()[0]?.getAttribute('data-sb-approval-status')).toBe('timedOut');
			} else {
				expect(document.querySelector('[data-sb-approval-unavailable]')).not.toBeNull();
				expect(document.body.textContent).not.toContain('Run command');
			}
		},
	);

	it('shows the focused request, ready to decide, even when the listing failed', async (): Promise<void> => {
		await renderInbox(
			inboxCentral({
				listing: 'unavailable',
				directRead: { kind: 'request', view: providerApproval('waiting') },
			}),
		);
		await until('focused', focusSettled);
		await until('the focused card', () => focusedCards().length === 1);

		const card = focusedCards()[0];
		expect(card?.getAttribute('data-sb-approval-status')).toBe('waiting');
		expect(card?.querySelector('button:not([disabled])')).not.toBeNull();
		expect(document.querySelector('[data-sb-live-approvals-status]')?.textContent).toContain(
			'Approvals are unavailable right now.',
		);
	});
});
