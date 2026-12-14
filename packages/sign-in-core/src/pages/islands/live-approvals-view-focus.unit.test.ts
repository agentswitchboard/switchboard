/// <reference lib="es2024.promise" />
// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionJoinApprovalPort } from '#sign-in-core/pages/islands/focused-approval-panel';
import { LiveApprovalsView } from '#sign-in-core/pages/islands/live-approvals-view';
import {
	organizationId,
	scriptedCentral,
	type ScriptedReply,
	type SentCall,
} from '#sign-in-core/pages/islands/organization-admin-test-harness';
import { click, until, uuid7 } from '#sign-in-core/pages/islands/workspace-members-test-harness';
import { admissionApproval } from '#sign-in-core/person-link/session-approvals-test-fixtures';

let root: Root;

beforeEach(() => {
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
		items: listed
			? [
					{
						requestId: focusedId,
						sessionId: agentSessionId,
						kind: 'providerApproval',
						state: { kind: 'waiting' },
						raisedAt,
						deadline,
					},
				]
			: [],
		next: null,
	};
}

/**
 * Central for the inbox: the panel's direct read of the focused request (the link's first call),
 * then the listing (with the focused request or without it, or failing) and one read per listed
 * request, which finds it still waiting: an older view than the direct read.
 */
function inboxCentral(props: {
	readonly listing: 'with-focused' | 'without-focused' | 'unavailable';
	readonly directRead: unknown;
	readonly sessionListing?: ScriptedReply;
}): ReturnType<typeof scriptedCentral> {
	let focusedReads = 0;
	return scriptedCentral({
		reply: (sent: SentCall): ScriptedReply => {
			if (sent.call === 'personSessionApproval')
				return (
					props.sessionListing ?? {
						kind: 'answer',
						body: { result: 'refused', reason: { kind: 'notPermitted' } },
					}
				);
			if (sent.call === 'listPersonApprovals') {
				if (props.listing === 'unavailable')
					return { kind: 'refuse', reason: { kind: 'centralFault' } };
				return {
					kind: 'answer',
					body: listedPage(props.listing === 'with-focused' && sent.body['filter'] === 'waiting'),
				};
			}
			if (sent.call !== 'readPersonApproval') throw new Error(`Unexpected ${sent.call}`);
			focusedReads += 1;
			// The panel mounts at once, so its direct read is the link's first call; any later read
			// is the listing's own, which still finds the request waiting.
			return {
				kind: 'answer',
				body:
					focusedReads === 1
						? props.directRead
						: { kind: 'request', view: providerApproval('waiting') },
			};
		},
	});
}

async function renderInbox(
	central: ReturnType<typeof scriptedCentral>,
	sessionJoinApprovalPort?: SessionJoinApprovalPort,
): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(
			React.createElement(LiveApprovalsView, {
				organizationId,
				organizationName: 'research',
				personLink: central.ports,
				pendingLogins: [],
				focusedApprovalId: focusedId,
				now: (): number => Date.parse(raisedAt),
				...(sessionJoinApprovalPort === undefined ? {} : { sessionJoinApprovalPort }),
			}),
		);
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

describe('LiveApprovalsView: the focused panel never waits on the inbox', () => {
	it('keeps the focus loading through page 11, then puts the requested session first', async () => {
		const eleventh = Promise.withResolvers<void>();
		let pages = 0;
		const central = scriptedCentral({
			reply: ({ call }) => {
				if (call === 'readPersonApproval') return { kind: 'answer', body: { kind: 'notVisible' } };
				if (call === 'listPersonApprovals') return { kind: 'answer', body: listedPage(false) };
				if (call === 'listOrganizationWorkspaces')
					return { kind: 'answer', body: { workspaces: [], next: null } };
				if (call !== 'personSessionApproval') throw new Error(call);
				pages++;
				const approvalId = pages === 11 ? focusedId : uuid7(String(pages));
				return {
					kind: 'answer',
					body: {
						result: 'page',
						approvals: [{ ...admissionApproval, approvalId }],
						next: { ownerPersonId: admissionApproval.ownerPersonId, approvalId },
					},
				};
			},
			holdReply: ({ call }) =>
				call === 'personSessionApproval' && pages === 11 ? eleventh.promise : undefined,
		});
		await renderInbox(central);
		expect(focusKind()).toBe('loading');
		expect(pages).toBe(11);
		expect(document.querySelector('[data-sb-approval-unavailable]')).toBeNull();
		await React.act(async () => {
			eleventh.resolve();
		});
		expect(focusKind()).toBe('live');
		expect(pages).toBe(11);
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

	it('shows a durable session_join approval while the inbox listing is still held', async (): Promise<void> => {
		const heldListing = Promise.withResolvers<undefined>();
		const central = scriptedCentral({
			reply: (sent: SentCall): ScriptedReply => {
				if (sent.call === 'personSessionApproval')
					return { kind: 'answer', body: { result: 'refused', reason: { kind: 'notPermitted' } } };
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
				if (sent.call === 'personSessionApproval')
					return { kind: 'answer', body: { result: 'refused', reason: { kind: 'notPermitted' } } };
				if (sent.call === 'listPersonApprovals')
					return { kind: 'answer', body: listedPage(sent.body['filter'] === 'waiting') };
				if (sent.call === 'decidePersonApproval')
					return { kind: 'answer', body: { kind: 'notVisible' } };
				if (sent.call !== 'readPersonApproval') throw new Error(`Unexpected ${sent.call}`);
				reads += 1;
				// The listing's read and the panel's read find it waiting; the read after deciding does not.
				return {
					kind: 'answer',
					body:
						reads <= 2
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
		await renderInbox(
			inboxCentral({
				listing: 'without-focused',
				directRead: { kind: 'request', view: providerApproval('waiting') },
			}),
		);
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
					if (sent.call === 'personSessionApproval')
						return {
							kind: 'answer',
							body: { result: 'refused', reason: { kind: 'notPermitted' } },
						};
					if (sent.call === 'listPersonApprovals') {
						const listed = !movedOn && sent.body['filter'] === 'waiting';
						return { kind: 'answer', body: listedPage(listed) };
					}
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
