/**
 * Test-only harness for the live `/approvals` island's unit tests: a stand-in central behind real
 * person-link frames, the island's own root, and the page actions the tests drive. Never imported
 * by production code.
 */
import type { PendingMachineLoginRow } from '@agent-collaboration/switchboard-auth-ui/approvals';
import { notifyManager, defaultScheduler } from '@tanstack/react-query';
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

import type { ApprovalViewer } from './mcp-tool-approval-records';
import { createPersonLinkStore, PersonLinkStoreProvider } from './person-link-store';
import { observeWaitingApprovals } from './waiting-approval-observer';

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
	readonly approvalCalls: readonly SentCall[];
	readonly sessionCalls: readonly (SentCall & { readonly link: number })[];
	/** Portal approval calls (`mcpPerson`), kept apart for the same reason. */
	readonly portalCalls: readonly SentCall[];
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

/**
 * A stand-in for central's person approval calls behind real person-link frames. It holds the
 * person's views; list (honoring its `waiting` or `all` filter, cursor and limit) and read answer from
 * them, and `decide` answers each decision. `list` and `read` may script a reply instead
 * (`undefined` keeps the view-based one); every reply is decided when its call is sent.
 */
export function standInCentral(props: {
	readonly views: readonly WireApprovalRequestView[];
	readonly organizationId?: typeof organizationId;
	readonly leaseReply?: (
		call: 'grantApprovalLease' | 'revokeApprovalLease' | 'listApprovalLeases',
		body: unknown,
		personId: string,
	) => unknown;
	readonly listMachines?: () => ScriptedReply;
	readonly sessionApproval?: (sent: SentCall & { readonly link: number }) => ScriptedReply;
	/** Central's answer to one Portal approval operation. By default there are none. */
	readonly portal?: (body: Readonly<Record<string, unknown>>) => ScriptedReply | undefined;
	readonly listWorkspaces?: () => ScriptedReply;
	readonly list?: (body: Readonly<Record<string, unknown>>) => ScriptedReply | undefined;
	readonly read?: (requestId: string) => ScriptedReply | undefined;
	readonly decide?: (body: Readonly<Record<string, unknown>>) => ScriptedReply;
}): StandInCentral {
	const calls: SentCall[] = [];
	const sessionCalls: (SentCall & { readonly link: number })[] = [];
	const workspaceCalls: SentCall[] = [];
	const portalCalls: SentCall[] = [];
	let linksOpened = 0;
	const views = new Map(props.views.map((view) => [view.requestId, view]));
	let ids = 0x100;
	function answerCall(sent: SentCall & { readonly link: number }): ScriptedReply {
		switch (sent.call) {
			case 'grantApprovalLease':
			case 'revokeApprovalLease':
			case 'listApprovalLeases': {
				if (!props.leaseReply) return { kind: 'refuse', reason: { kind: 'notPermitted' } };
				const body = props.leaseReply(sent.call, sent.body, personId);
				return typeof body === 'object' && body !== null && 'kind' in body && body.kind === 'close'
					? { kind: 'close' }
					: { kind: 'answer', body };
			}
			case 'personSessionApproval':
				return (
					props.sessionApproval?.(sent) ?? {
						kind: 'answer',
						body: { result: 'refused', reason: { kind: 'notPermitted' } },
					}
				);
			case 'mcpPerson':
				return (
					props.portal?.(sent.body) ?? {
						kind: 'answer',
						body:
							sent.body['operation'] === 'listMcpToolApprovals'
								? { result: 'approvals', approvals: [], next: null }
								: { result: 'refused', reason: { kind: 'notFound' } },
					}
				);
			case 'listPersonApprovals': {
				const scripted = props.list?.(sent.body);
				if (scripted !== undefined) return scripted;
				const waitingOnly = sent.body['filter'] === 'waiting';
				const matching = [...views.values()].filter(
					(view) => !waitingOnly || view.state.kind === 'waiting',
				);
				const start = matching.findIndex((view) => view.requestId === sent.body['cursor']) + 1;
				const limit = sent.body['limit'];
				const items = matching.slice(start, start + (typeof limit === 'number' ? limit : 50));
				const next = start + items.length < matching.length ? items.at(-1)?.requestId : null;
				return { kind: 'answer', body: { kind: 'page', items, next } };
			}
			case 'readPersonApproval': {
				const requestId = String(sent.body['requestId']);
				return props.read?.(requestId) ?? readReply(views, requestId);
			}
			case 'decidePersonApproval':
				return props.decide?.(sent.body) ?? { kind: 'answer', body: { kind: 'tooLate' } };
			case 'listOrganizationMachines':
				return props.listMachines?.() ?? { kind: 'answer', body: { machines: [], next: null } };
			case 'listOrganizationWorkspaces':
				return props.listWorkspaces?.() ?? { kind: 'answer', body: { workspaces: [], next: null } };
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
										reply: {
											call,
											envelope: {
												target: props.organizationId ?? organizationId,
												body: scripted.body,
											},
										},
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
						else if (sent.call === 'mcpPerson') portalCalls.push(sent);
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
		get approvalCalls() {
			return calls.filter(({ call }) => call !== 'listOrganizationMachines');
		},
		sessionCalls,
		workspaceCalls,
		portalCalls,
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
let stopBadge: (() => void) | undefined;

/** A fresh root per test in the calling file, unmounted after it. */
export function useLiveApprovalsRoot(): void {
	beforeEach(() => {
		notifyManager.setScheduler(queueMicrotask);
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		host = document.createElement('div');
		document.body.append(host);
		root = createRoot(host);
	});
	afterEach(async () => {
		await unmountLiveApprovals();
		notifyManager.setScheduler(defaultScheduler);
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
	stopBadge?.();
	stopBadge = undefined;
}

function LocationReader(props: {
	readonly capture: (read: () => PublishedAgentLocation | null) => void;
}): null {
	const read = useCurrentAgentLocation();
	const { capture } = props;
	React.useImperativeHandle(
		(current: (() => PublishedAgentLocation | null) | null) => {
			if (current) capture(current);
		},
		() => read,
		[read],
	);
	return null;
}

function hasLoadingCardChunk(): boolean {
	return Array.from(
		document.querySelectorAll('[data-approvals-stack] [role="status"][aria-busy="true"]'),
	).some(
		({ textContent }) =>
			textContent?.includes('Loading approvals…') === true ||
			textContent?.includes('Loading request…') === true,
	);
}

/**
 * Waits for the cards' code, then for the cards. React may keep a skeleton up to 300 ms after the
 * code is here. While a test holds a list, the queue still loads and there is no card to wait for.
 */
async function settleCards(): Promise<void> {
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
	if (document.querySelector('[aria-label="Loading approvals"]') === null && hasLoadingCardChunk())
		await vi.waitFor(() => expect(hasLoadingCardChunk()).toBe(false));
}

export async function renderLiveApprovals(props: {
	readonly organizationId?: typeof organizationId;
	readonly captureLocation?: (read: () => PublishedAgentLocation | null) => void;
	readonly now?: () => number;
	readonly viewer?: ApprovalViewer;
	readonly ports: PersonLinkCallPorts;
	readonly pendingLogins?: readonly PendingMachineLoginRow[];
	readonly waitingCounts?: number[];
	readonly focusedApprovalId?: string;
	readonly sessionApprovalFactors?: SessionApprovalFactors;
}): Promise<void> {
	const waitingCounts = props.waitingCounts;
	const store = waitingCounts
		? createPersonLinkStore({
				organizationId: props.organizationId ?? organizationId,
				ports: props.ports,
			})
		: undefined;
	if (store && waitingCounts) {
		stopBadge?.();
		const stop = observeWaitingApprovals({
			store,
			now: props.now ?? fixedNow,
			onCount: (waiting): void => {
				if (waiting.kind === 'counted') waitingCounts.push(waiting.count);
			},
		});
		stopBadge = (): void => {
			stop();
			store.close();
		};
	}
	await React.act(async () => {
		const view = React.createElement(
			AgentLocationProvider,
			null,
			props.captureLocation
				? React.createElement(LocationReader, { capture: props.captureLocation })
				: null,
			React.createElement(LiveApprovalsView, {
				organizationId: props.organizationId ?? organizationId,
				organizationName: 'Research',
				personLink: props.ports,
				pendingLogins: props.pendingLogins ?? [
					{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' },
				],
				now: props.now ?? fixedNow,
				...(props.viewer === undefined ? {} : { viewer: props.viewer }),
				...(props.focusedApprovalId === undefined
					? {}
					: { focusedApprovalId: props.focusedApprovalId }),
				...(props.sessionApprovalFactors === undefined
					? {}
					: { sessionApprovalFactors: props.sessionApprovalFactors }),
			}),
		);
		root?.render(
			store ? React.createElement(PersonLinkStoreProvider, { value: store }, view) : view,
		);
	});
	await settleCards();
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
	// A card the click shows for the first time loads its code first.
	await settleCards();
}

/** The Status chip's text, for example `Waiting 3+`. It never has a clear button. */
export function shownStatus(): string | undefined {
	const chip = document.querySelector('[data-filter="Status"]');
	expect(chip?.querySelectorAll('button')).toHaveLength(1);
	return chip?.querySelector('button')?.getAttribute('aria-label')?.replace('Status: ', '');
}

export async function openFilter(
	label: 'Status' | 'Workspace' | 'Machine',
): Promise<HTMLElement[]> {
	await click(
		document.querySelector<HTMLButtonElement>(`[data-filter="${label}"] button`) ?? undefined,
	);
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
	return Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
}

/** Every status with its count, in menu order: `Waiting (1)`, `Decided`, `All`. */
export async function statusOptions(): Promise<(string | undefined)[]> {
	const options = await openFilter('Status');
	const labels = options.map((option) => option.textContent?.trim());
	await chooseOption(options, labels.find((label) => label?.startsWith(currentStatus())) ?? '');
	return labels;
}

function currentStatus(): string {
	return shownStatus()?.split(' ')[0] ?? '';
}

async function chooseOption(options: readonly HTMLElement[], start: string): Promise<void> {
	const option = options.find((item) => item.textContent?.trim().startsWith(start));
	expect(option).toBeDefined();
	await React.act(async () => option?.click());
}

export async function chooseFilter(
	label: 'Status' | 'Workspace' | 'Machine',
	option: string,
): Promise<void> {
	await chooseOption(await openFilter(label), option);
}
