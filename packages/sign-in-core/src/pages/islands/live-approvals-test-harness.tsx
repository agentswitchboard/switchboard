/**
 * Test-only harness for the live `/approvals` island's unit tests: a stand-in central behind real
 * person-link frames, the island's own root, and the page actions the tests drive. Never imported
 * by production code.
 */
import type { PendingMachineLoginRow } from '@agent-collaboration/switchboard-auth-ui/approvals';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { z } from 'zod';

import {
	AgentLocationProvider,
	useCurrentAgentLocation,
	type PublishedAgentLocation,
} from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import { LiveApprovalsView } from '#sign-in-core/pages/islands/live-approvals-view';
import type { SessionApprovalFactors } from '#sign-in-core/pages/islands/live-session-approvals';
import type {
	PersonLinkCallPorts,
	PersonLinkConnection,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type {
	PersonLinkSocketEvent,
	WireApprovalRequestView,
} from '#sign-in-core/person-link/person-link-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

export const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
export const approvalId = '019a3dce-2000-7000-8000-0000000000d1';
export const allowDeclineId = '019a3dce-2000-7000-8000-0000000000d2';
export const endedAllowDeclineId = '019a3dce-2000-7000-8000-0000000000d3';
export const personId = '019a3dce-2000-7000-8000-0000000000f1';
/** The agent session that raised every request here (central's `CentralSessionId`). */
export const agentSessionId = '019a3dce-2000-7000-8000-0000000000c1';
const approvalWindow = { raisedAt: '2026-11-23T11:30:00Z', deadline: '2026-11-23T13:00:00Z' };
const fixedNow = (): number => Date.parse('2026-11-23T12:00:00Z');

const sentFrameSchema = z.object({
	correlationId: z.string(),
	request: z.object({
		call: z.string(),
		envelope: z.object({ body: z.record(z.string(), z.unknown()) }),
	}),
});

export interface SentCall {
	readonly call: string;
	readonly body: Readonly<Record<string, unknown>>;
}

/** What the stand-in central does with one call; `held` answers once the test releases it. */
export type ScriptedReply =
	| { readonly kind: 'answer'; readonly body: unknown }
	| { readonly kind: 'refuse'; readonly reason: unknown }
	| { readonly kind: 'close' }
	| { readonly kind: 'held'; readonly release: Promise<ScriptedReply> };

/** Replies in arrival order; a read before a reply arrives waits for it. */
function replyQueue(): {
	readonly push: (event: PersonLinkSocketEvent) => void;
	readonly next: () => Promise<PersonLinkSocketEvent>;
} {
	const ready: PersonLinkSocketEvent[] = [];
	const readers: ((event: PersonLinkSocketEvent) => void)[] = [];
	return {
		push: (event): void => {
			const reader = readers.shift();
			if (reader === undefined) ready.push(event);
			else reader(event);
		},
		next: async (): Promise<PersonLinkSocketEvent> => {
			const event = ready.shift();
			if (event !== undefined) return event;
			return new Promise((resolve) => {
				readers.push(resolve);
			});
		},
	};
}

export interface StandInCentral {
	readonly ports: PersonLinkCallPorts;
	readonly calls: readonly SentCall[];
	readonly sessionCalls: readonly (SentCall & { readonly link: number })[];
	/** `listOrganizationWorkspaces` calls, kept apart so approval call lists stay exact. */
	readonly workspaceCalls: readonly SentCall[];
	readonly views: Map<string, WireApprovalRequestView>;
	readonly decisions: () => readonly Readonly<Record<string, unknown>>[];
}

/** The current-view reply for one read, as central answers it from `views`. */
export function readReply(
	views: ReadonlyMap<string, WireApprovalRequestView>,
	requestId: string,
): ScriptedReply {
	const view = views.get(requestId);
	return {
		kind: 'answer',
		body: view === undefined ? { kind: 'notVisible' } : { kind: 'request', view },
	};
}

/** One view as central's listing summarizes it. */
export function listedSummary(view: WireApprovalRequestView): unknown {
	return {
		requestId: view.requestId,
		sessionId: view.sessionId,
		kind: view.kind,
		state:
			view.state.kind === 'waiting' ? { kind: 'waiting' } : { kind: 'ended', ending: 'decided' },
		raisedAt: view.window.raisedAt,
		deadline: view.window.deadline,
	};
}

/** One `ListOrganizationWorkspaces` entry for an active workspace the caller manages. */
export function listedWorkspace(workspaceId: string, name: string): unknown {
	return {
		workspace: { workspaceId, name, description: '', state: 'active' },
		callerMembership: 'activeManager',
	};
}

/**
 * A stand-in for central's person approval calls behind real person-link frames. It holds the
 * person's views; list (honoring its `waiting` or `all` filter, on one page) and read answer from
 * them, and `decide` answers each decision. `list` and `read` may script a reply instead
 * (`undefined` keeps the view-based one); every reply is decided when its call is sent.
 * `listOrganizationWorkspaces` lists `workspaces` (none by default) on one page, unless
 * `listWorkspaces` scripts its reply.
 */
export function standInCentral(props: {
	readonly views: readonly WireApprovalRequestView[];
	readonly sessionApproval?: (sent: SentCall & { readonly link: number }) => ScriptedReply;
	readonly list?: (body: Readonly<Record<string, unknown>>) => ScriptedReply | undefined;
	readonly read?: (requestId: string) => ScriptedReply | undefined;
	readonly decide?: (body: Readonly<Record<string, unknown>>) => ScriptedReply;
	/** Entries as `listedWorkspace` builds them. */
	readonly workspaces?: readonly unknown[];
	readonly listWorkspaces?: (body: Readonly<Record<string, unknown>>) => ScriptedReply;
}): StandInCentral {
	const calls: SentCall[] = [];
	const sessionCalls: (SentCall & { readonly link: number })[] = [];
	const workspaceCalls: SentCall[] = [];
	let linksOpened = 0;
	const views = new Map(props.views.map((view) => [view.requestId, view]));
	let ids = 0x100;
	function answerCall(sent: SentCall & { readonly link: number }): ScriptedReply {
		switch (sent.call) {
			case 'personSessionApproval':
				return (
					props.sessionApproval?.(sent) ?? {
						kind: 'answer',
						body: { result: 'refused', reason: { kind: 'notPermitted' } },
					}
				);
			case 'listPersonApprovals': {
				const scripted = props.list?.(sent.body);
				if (scripted !== undefined) return scripted;
				const waitingOnly = sent.body['filter'] === 'waiting';
				const items = [...views.values()]
					.filter((view) => !waitingOnly || view.state.kind === 'waiting')
					.map(listedSummary);
				return { kind: 'answer', body: { kind: 'page', items, next: null } };
			}
			case 'readPersonApproval': {
				const requestId = String(sent.body['requestId']);
				return props.read?.(requestId) ?? readReply(views, requestId);
			}
			case 'decidePersonApproval':
				return props.decide?.(sent.body) ?? { kind: 'answer', body: { kind: 'tooLate' } };
			case 'listOrganizationWorkspaces':
				return (
					props.listWorkspaces?.(sent.body) ?? {
						kind: 'answer',
						body: { workspaces: props.workspaces ?? [], next: null },
					}
				);
			default:
				throw new Error(`Unexpected call ${sent.call}`);
		}
	}
	const ports: PersonLinkCallPorts = {
		nextId: (): string => {
			ids += 1;
			return `019a3dce-2000-7000-8000-${ids.toString(16).padStart(12, '0')}`;
		},
		openPersonLink: async (): Promise<PersonLinkConnection> => {
			const link = ++linksOpened;
			let open = true;
			const replies = replyQueue();
			function deliver(correlationId: string, call: string, scripted: ScriptedReply): void {
				if (scripted.kind === 'held') {
					void scripted.release.then((released) => {
						deliver(correlationId, call, released);
					});
					return;
				}
				if (scripted.kind === 'close') {
					open = false;
					replies.push({ kind: 'closed', code: 4104 });
					return;
				}
				replies.push({
					kind: 'text',
					text: JSON.stringify({
						kind: 'centralCallReply',
						correlationId,
						result:
							scripted.kind === 'answer'
								? {
										kind: 'answered',
										reply: { call, envelope: { target: organizationId, body: scripted.body } },
									}
								: { kind: 'refused', reason: scripted.reason },
					}),
				});
			}
			return {
				kind: 'open',
				isOpen: () => open,
				close: (): void => {
					open = false;
				},
				socket: {
					send: (text: string): void => {
						const frame = sentFrameSchema.parse(JSON.parse(text));
						const sent = { call: frame.request.call, body: frame.request.envelope.body };
						if (sent.call === 'personSessionApproval') sessionCalls.push({ ...sent, link });
						else if (sent.call === 'listOrganizationWorkspaces') workspaceCalls.push(sent);
						else calls.push(sent);
						deliver(frame.correlationId, sent.call, answerCall({ ...sent, link }));
					},
					next: replies.next,
				},
			};
		},
	};
	return {
		ports,
		calls,
		sessionCalls,
		workspaceCalls,
		views,
		decisions: () =>
			calls.filter((sent) => sent.call === 'decidePersonApproval').map((sent) => sent.body),
	};
}

export const providerApprovalView: WireApprovalRequestView = {
	kind: 'providerApproval',
	requestId: approvalId,
	sessionId: agentSessionId,
	offer: {
		title: 'Run the migration',
		description: null,
		subject: 'pnpm db:migrate',
		options: [
			{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
			{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
		],
	},
	state: { kind: 'waiting', status: 'pending' },
	window: approvalWindow,
};

/** Option IDs of the Allow/Decline provider approval: one tap each, for this request only. */
export const allowOptionId = 1;
export const declineOptionId = 2;

/** A provider approval offering exactly Allow and Decline, in the given state. */
export function allowDeclineApprovalView(
	requestId: string,
	state: Extract<WireApprovalRequestView, { readonly kind: 'providerApproval' }>['state'],
): WireApprovalRequestView {
	return {
		kind: 'providerApproval',
		requestId,
		sessionId: agentSessionId,
		offer: {
			title: 'Start a review session',
			description: null,
			subject: null,
			options: [
				{ id: allowOptionId, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{
					id: declineOptionId,
					label: 'Decline',
					effect: 'decline',
					lasts: { kind: 'thisRequest' },
				},
			],
		},
		state,
		window: approvalWindow,
	};
}

/** The Allow/Decline approval once this person chose `optionId`. */
export function decidedAllowDeclineView(
	requestId: string,
	optionId: number,
): WireApprovalRequestView {
	return allowDeclineApprovalView(requestId, {
		kind: 'ended',
		ending: { kind: 'giver', decision: { by: { kind: 'person', personId }, answer: optionId } },
		endedAt: '2026-11-23T12:01:00Z',
		delivery: { kind: 'owed' },
	});
}

export const waitingAllowDecline = allowDeclineApprovalView(allowDeclineId, {
	kind: 'waiting',
	status: 'pending',
});
export const timedOutAllowDecline = allowDeclineApprovalView(endedAllowDeclineId, {
	kind: 'ended',
	ending: { kind: 'standing', ending: { kind: 'timedOut' } },
	endedAt: approvalWindow.deadline,
	delivery: { kind: 'owed' },
});

let host: HTMLDivElement | null = null;
let root: Root | null = null;

/** A fresh root per test in the calling file, unmounted after it. */
export function useLiveApprovalsRoot(): void {
	beforeEach(() => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		host = document.createElement('div');
		document.body.append(host);
		root = createRoot(host);
	});
	afterEach(async () => {
		await unmountLiveApprovals();
		host?.remove();
		host = null;
		vi.unstubAllGlobals();
	});
}

export async function unmountLiveApprovals(): Promise<void> {
	await React.act(async () => {
		root?.unmount();
	});
	root = null;
}

function LocationReader(props: {
	readonly capture: (read: () => PublishedAgentLocation | null) => void;
}): null {
	const read = useCurrentAgentLocation();
	const { capture } = props;
	React.useLayoutEffect(() => capture(read), [capture, read]);
	return null;
}

export async function renderLiveApprovals(props: {
	readonly captureLocation?: (read: () => PublishedAgentLocation | null) => void;
	readonly now?: () => number;
	readonly ports: PersonLinkCallPorts;
	readonly pendingLogins?: readonly PendingMachineLoginRow[];
	readonly waitingCounts?: number[];
	readonly focusedApprovalId?: string;
	readonly sessionApprovalFactors?: SessionApprovalFactors;
}): Promise<void> {
	const waitingCounts = props.waitingCounts;
	await React.act(async () => {
		root?.render(
			React.createElement(
				AgentLocationProvider,
				null,
				props.captureLocation
					? React.createElement(LocationReader, { capture: props.captureLocation })
					: null,
				React.createElement(LiveApprovalsView, {
					organizationId,
					organizationName: 'Research',
					personLink: props.ports,
					pendingLogins: props.pendingLogins ?? [
						{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' },
					],
					now: props.now ?? fixedNow,
					...(props.focusedApprovalId === undefined
						? {}
						: { focusedApprovalId: props.focusedApprovalId }),
					...(props.sessionApprovalFactors === undefined
						? {}
						: { sessionApprovalFactors: props.sessionApprovalFactors }),
					...(waitingCounts === undefined
						? {}
						: {
								onWaitingCountChange: (count: number): void => {
									waitingCounts.push(count);
								},
							}),
				}),
			),
		);
	});
}

export function card(requestId: string): HTMLElement | null {
	return document.querySelector<HTMLElement>(`[data-sb-approval-card="${requestId}"]`);
}

export function cardStatus(requestId: string): string | null | undefined {
	return card(requestId)?.getAttribute('data-sb-approval-status');
}

export function cardButton(requestId: string, label: string): HTMLButtonElement | undefined {
	return Array.from(card(requestId)?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
		(button) => button.textContent?.trim() === label,
	);
}

export function pageButton(label: string): HTMLButtonElement | undefined {
	return Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
		(button) => button.textContent?.trim() === label,
	);
}

export function statusWords(): string {
	return document.querySelector('[data-sb-live-approvals-status]')?.textContent?.trim() ?? '';
}

export async function click(button: HTMLButtonElement | undefined): Promise<void> {
	expect(button).toBeDefined();
	await React.act(async () => {
		button?.click();
	});
}
