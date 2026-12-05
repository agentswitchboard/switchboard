// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	decisionOutcomeWords,
	LiveApprovalsView,
} from '#sign-in-core/pages/islands/live-approvals-view';
import type {
	PersonLinkCallPorts,
	PersonLinkConnection,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type {
	PersonLinkSocketEvent,
	WireApprovalRequestView,
} from '#sign-in-core/person-link/person-link-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const approvalId = '019a3dce-2000-7000-8000-0000000000d1';
const callId = '019a3dce-2000-7000-8000-0000000000d2';
const endedCallId = '019a3dce-2000-7000-8000-0000000000d3';
const personId = '019a3dce-2000-7000-8000-0000000000f1';
const approvalWindow = { raisedAt: '2026-11-23T11:30:00Z', deadline: '2026-11-23T13:00:00Z' };
const fixedNow = (): number => Date.parse('2026-11-23T12:00:00Z');

const sentFrameSchema = z.object({
	correlationId: z.string(),
	request: z.object({
		call: z.string(),
		envelope: z.object({ body: z.record(z.string(), z.unknown()) }),
	}),
});

interface SentCall {
	readonly call: string;
	readonly body: Readonly<Record<string, unknown>>;
}

/** What the stand-in central does with one call; `held` answers once the test releases it. */
type ScriptedReply =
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

/**
 * A stand-in for central's person approval calls behind real person-link frames. It holds the
 * person's views; list and read answer from them, and `decide` answers each decision.
 */
function standInCentral(props: {
	readonly views: readonly WireApprovalRequestView[];
	readonly list?: () => ScriptedReply | undefined;
	readonly decide?: (body: Readonly<Record<string, unknown>>) => ScriptedReply;
}): {
	readonly ports: PersonLinkCallPorts;
	readonly calls: readonly SentCall[];
	readonly views: Map<string, WireApprovalRequestView>;
	readonly decisions: () => readonly Readonly<Record<string, unknown>>[];
} {
	const calls: SentCall[] = [];
	const views = new Map(props.views.map((view) => [view.requestId, view]));
	let ids = 0x100;
	function answerCall(sent: SentCall): ScriptedReply {
		switch (sent.call) {
			case 'listPersonApprovals': {
				const scripted = props.list?.();
				if (scripted !== undefined) return scripted;
				const items = [...views.values()].map((view) => ({
					requestId: view.requestId,
					kind: view.kind,
					state:
						view.state.kind === 'waiting'
							? { kind: 'waiting' }
							: { kind: 'ended', ending: 'decided' },
					raisedAt: view.window.raisedAt,
					deadline: view.window.deadline,
				}));
				return { kind: 'answer', body: { kind: 'page', items, next: null } };
			}
			case 'readPersonApproval': {
				const view = views.get(String(sent.body['requestId']));
				return {
					kind: 'answer',
					body: view === undefined ? { kind: 'notVisible' } : { kind: 'request', view },
				};
			}
			case 'decidePersonApproval':
				return props.decide?.(sent.body) ?? { kind: 'answer', body: { kind: 'tooLate' } };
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
						calls.push(sent);
						deliver(frame.correlationId, sent.call, answerCall(sent));
					},
					next: replies.next,
				},
			};
		},
	};
	return {
		ports,
		calls,
		views,
		decisions: () =>
			calls.filter((sent) => sent.call === 'decidePersonApproval').map((sent) => sent.body),
	};
}

const providerApprovalView: WireApprovalRequestView = {
	kind: 'providerApproval',
	requestId: approvalId,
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

function unprovenCallView(
	requestId: string,
	state: Extract<WireApprovalRequestView, { readonly kind: 'unprovenCall' }>['state'],
): WireApprovalRequestView {
	return {
		kind: 'unprovenCall',
		requestId,
		offer: {
			operation: {
				kind: 'startSession',
				agentProgram: 'claude',
				workingFolder: '/work/app',
				mode: 'review',
				workFolders: ['/work/app'],
			},
		},
		state,
		window: approvalWindow,
	};
}

const waitingCall = unprovenCallView(callId, { kind: 'waiting' });
const timedOutCall = unprovenCallView(endedCallId, {
	kind: 'ended',
	ending: { kind: 'timedOut' },
	endedAt: approvalWindow.deadline,
	delivery: { kind: 'owed' },
});

let host: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	host = document.createElement('div');
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	if (root !== null) {
		await React.act(async () => {
			root?.unmount();
		});
		root = null;
	}
	host?.remove();
	host = null;
	vi.unstubAllGlobals();
});

async function renderLiveApprovals(props: {
	readonly ports: PersonLinkCallPorts;
	readonly canApproveMachines?: boolean;
	readonly waitingCounts?: number[];
}): Promise<void> {
	const waitingCounts = props.waitingCounts;
	await React.act(async () => {
		root?.render(
			React.createElement(LiveApprovalsView, {
				organizationId,
				organizationName: 'Research',
				personLink: props.ports,
				canApproveMachines: props.canApproveMachines ?? true,
				pendingLogins: [{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' }],
				now: fixedNow,
				...(waitingCounts === undefined
					? {}
					: {
							onWaitingCountChange: (count: number): void => {
								waitingCounts.push(count);
							},
						}),
			}),
		);
	});
}

function card(requestId: string): HTMLElement | null {
	return document.querySelector<HTMLElement>(`[data-sb-approval-card="${requestId}"]`);
}

function cardButton(requestId: string, label: string): HTMLButtonElement | undefined {
	return Array.from(card(requestId)?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
		(button) => button.textContent?.trim() === label,
	);
}

function statusWords(): string {
	return document.querySelector('[data-sb-live-approvals-status]')?.textContent?.trim() ?? '';
}

async function click(button: HTMLButtonElement | undefined): Promise<void> {
	expect(button).toBeDefined();
	await React.act(async () => {
		button?.click();
	});
}

it("renders central's approvals above the machine logins, without Abort, and counts the waiting ones", async () => {
	// Arrange
	const central = standInCentral({ views: [providerApprovalView, waitingCall, timedOutCall] });
	const waitingCounts: number[] = [];

	// Act
	await renderLiveApprovals({ ports: central.ports, waitingCounts });
	await vi.waitFor(() => {
		expect(document.querySelectorAll('[data-sb-approval-card]')).toHaveLength(3);
	});

	// Assert
	expect(document.querySelector('[data-sb-view="m2-approvals-inbox"]')?.textContent).toContain(
		'2 waiting',
	);
	expect(card(endedCallId)?.getAttribute('data-sb-approval-status')).toBe('timedOut');
	expect(cardButton(callId, 'Abort')).toBeUndefined();
	expect(cardButton(callId, 'Allow')?.disabled).toBe(false);
	const machineLogins = document.querySelector('section[aria-label="Machine logins"]');
	expect(machineLogins?.querySelector('[data-sb-view="approvals-home"]')).not.toBeNull();
	expect(machineLogins?.textContent).toContain('build-mac');
	expect(waitingCounts.at(-1)).toBe(2);
	expect(central.calls.map((sent) => sent.call)).toStrictEqual([
		'listPersonApprovals',
		'readPersonApproval',
		'readPersonApproval',
		'readPersonApproval',
	]);
	expect(central.calls[0]?.body).toStrictEqual({ filter: 'all' });
});

it('decides a provider approval with one tap, locks the card in flight, then shows it resolved', async () => {
	// Arrange
	const release = Promise.withResolvers<ScriptedReply>();
	const central = standInCentral({
		views: [providerApprovalView, waitingCall],
		decide: () => ({ kind: 'held', release: release.promise }),
	});
	const waitingCounts: number[] = [];
	await renderLiveApprovals({ ports: central.ports, waitingCounts });
	await vi.waitFor(() => {
		expect(card(approvalId)).not.toBeNull();
	});
	const allowOnce = card(approvalId)?.querySelector<HTMLButtonElement>(
		'button[aria-keyshortcuts="1"]',
	);

	// Act: one tap, and central holds its reply.
	await click(allowOnce ?? undefined);
	await vi.waitFor(() => {
		expect(central.decisions()).toHaveLength(1);
	});
	const lockedWhileHeld = allowOnce?.disabled;
	central.views.set(approvalId, {
		...providerApprovalView,
		state: {
			kind: 'ended',
			ending: { kind: 'giver', decision: { by: { kind: 'person', personId }, answer: 1 } },
			endedAt: '2026-11-23T12:01:00Z',
			delivery: { kind: 'owed' },
		},
	});
	await React.act(async () => {
		release.resolve({
			kind: 'answer',
			body: {
				kind: 'savedDecision',
				decision: { by: { kind: 'person', personId }, answer: { kind: 'approval', optionId: 1 } },
			},
		});
		await release.promise;
	});

	// Assert
	await vi.waitFor(() => {
		expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('decided');
	});
	expect(lockedWhileHeld).toBe(true);
	const [decided] = central.decisions();
	expect(central.decisions()).toHaveLength(1);
	expect(decided?.['requestId']).toBe(approvalId);
	expect(decided?.['answer']).toStrictEqual({ kind: 'approval', optionId: 1 });
	expect(z.uuidv7().safeParse(decided?.['operationId']).success).toBe(true);
	expect(central.calls.at(-1)).toStrictEqual({
		call: 'readPersonApproval',
		body: { requestId: approvalId },
	});
	expect(statusWords()).toBe('');
	expect(waitingCounts.at(-1)).toBe(1);
});

it.each<{ readonly second: 'Allow' | 'Decline'; readonly sameOperation: boolean }>([
	{ second: 'Allow', sameOperation: true },
	{ second: 'Decline', sameOperation: false },
])(
	'after no reply, sending $second reuses the operation ID: $sameOperation',
	async ({ second, sameOperation }) => {
		// Arrange: the first decision's link closes before central answers.
		let decides = 0;
		const central = standInCentral({
			views: [waitingCall],
			decide: (body) => {
				decides += 1;
				if (decides === 1) return { kind: 'close' };
				const answer = z.object({ decision: z.enum(['allow', 'decline']) }).parse(body['answer']);
				central.views.set(
					callId,
					unprovenCallView(callId, {
						kind: 'ended',
						ending: { kind: 'giver', decision: answer.decision, personId },
						endedAt: '2026-11-23T12:01:00Z',
						delivery: { kind: 'owed' },
					}),
				);
				return {
					kind: 'answer',
					body: {
						kind: 'savedDecision',
						decision: {
							by: { kind: 'person', personId },
							answer: { kind: 'unprovenCall', decision: answer.decision },
						},
					},
				};
			},
		});
		await renderLiveApprovals({ ports: central.ports });
		await vi.waitFor(() => {
			expect(cardButton(callId, 'Allow')).toBeDefined();
		});

		// Act
		await click(cardButton(callId, 'Allow'));
		await vi.waitFor(() => {
			expect(statusWords()).toBe('Central did not answer. Your decision is safe to send again.');
		});
		await click(cardButton(callId, second));

		// Assert
		await vi.waitFor(() => {
			expect(card(callId)?.getAttribute('data-sb-approval-status')).not.toBe('waiting');
		});
		const [first, retried] = central.decisions();
		expect(retried?.['operationId'] === first?.['operationId']).toBe(sameOperation);
		expect(retried?.['answer']).toStrictEqual({
			kind: 'unprovenCall',
			decision: second === 'Allow' ? 'allow' : 'decline',
		});
		expect(statusWords()).toBe('');
	},
);

it('says the person may not decide approvals and still shows their machine logins', async () => {
	// Arrange
	const central = standInCentral({
		views: [waitingCall],
		list: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
	});
	const waitingCounts: number[] = [];

	// Act
	await renderLiveApprovals({ ports: central.ports, waitingCounts });

	// Assert
	await vi.waitFor(() => {
		expect(statusWords()).toBe(
			'You do not have permission to decide approvals in this organization.',
		);
	});
	expect(document.querySelector('[data-sb-view="m2-approvals-inbox"]')).toBeNull();
	expect(document.querySelector('[data-sb-view="approvals-home"]')).not.toBeNull();
	expect(waitingCounts.at(-1)).toBe(0);
	expect(central.calls).toHaveLength(1);
});

it('says approvals are unavailable when central does not answer, and Refresh loads them', async () => {
	// Arrange: the first listing's link closes; later ones answer.
	let listings = 0;
	const central = standInCentral({
		views: [waitingCall],
		list: () => {
			listings += 1;
			return listings === 1 ? { kind: 'close' } : undefined;
		},
	});
	await renderLiveApprovals({ ports: central.ports, canApproveMachines: false });
	await vi.waitFor(() => {
		expect(statusWords()).toBe('Approvals are unavailable right now. Refresh to try again.');
	});
	expect(card(callId)).toBeNull();

	// Act
	const refresh = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
		(button) => button.textContent?.trim() === 'Refresh',
	);
	await vi.waitFor(() => {
		expect(refresh?.disabled).toBe(false);
	});
	await click(refresh);

	// Assert
	await vi.waitFor(() => {
		expect(card(callId)).not.toBeNull();
	});
	expect(statusWords()).toBe('');
	expect(listings).toBe(2);
});

it.each([
	{ outcome: { kind: 'tooLate' }, words: 'This request ended before your decision arrived.' },
	{
		outcome: {
			kind: 'alreadyDecided',
			by: { kind: 'person', personId },
			at: '2026-11-23T12:01:00Z',
		},
		words: 'This request was already decided.',
	},
	{
		outcome: { kind: 'invalid', reason: { kind: 'invalidAnswer', reason: { kind: 'wrongKind' } } },
		words: 'Central did not accept that answer (wrongKind).',
	},
	{ outcome: { kind: 'notVisible' }, words: 'This request is no longer visible to you.' },
	{
		outcome: { kind: 'operationConflict' },
		words: 'That decision conflicts with an earlier one. Choose again.',
	},
] as const)('tells the person central answered $outcome.kind', async ({ outcome, words }) => {
	// Arrange
	const central = standInCentral({
		views: [waitingCall],
		decide: () => ({ kind: 'answer', body: outcome }),
	});
	await renderLiveApprovals({ ports: central.ports });
	await vi.waitFor(() => {
		expect(cardButton(callId, 'Decline')).toBeDefined();
	});

	// Act
	await click(cardButton(callId, 'Decline'));

	// Assert
	await vi.waitFor(() => {
		expect(statusWords()).toBe(words);
	});
	expect(decisionOutcomeWords(outcome)).toBe(words);
	expect(central.decisions()).toHaveLength(1);
});
