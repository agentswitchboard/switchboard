/// <reference lib="es2024.promise" />
// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	FocusedApprovalPanel,
	type FocusedApprovalPanelProps,
	type FocusedLiveApprovalRead,
	type SessionJoinApprovalData,
	type SessionJoinApprovalPort,
	type SessionJoinApprovalRead,
	type SessionJoinDecisionInput,
	type SessionJoinDecisionOutcome,
} from '#sign-in-core/pages/islands/focused-approval-panel';
import {
	click,
	settle,
	until,
	uuid7,
} from '#sign-in-core/pages/islands/workspace-members-test-harness';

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

const organizationId = uuid7('a1');
const focusedId = uuid7('e1');
const otherId = uuid7('e2');

function sessionJoin(
	requestId: string,
	status: SessionJoinApprovalData['status'] = 'waiting',
): SessionJoinApprovalData {
	return {
		requestId,
		status,
		expiresLabel: 'Expires in 9m',
		harness: 'claude-code',
		sessionId: 'session-7f3a',
		machineLabel: 'build-runner-02',
		workspaceName: 'research',
		workspaceId: uuid7('c1'),
	};
}

/** A port whose reads and decisions answer from the scripts, recording each decision sent. */
function scriptedPort(scripts: {
	readonly read: (requestId: string) => Promise<SessionJoinApprovalRead> | SessionJoinApprovalRead;
	readonly decide?: (
		input: SessionJoinDecisionInput,
		attempt: number,
	) => SessionJoinDecisionOutcome | Promise<SessionJoinDecisionOutcome>;
}): SessionJoinApprovalPort & { readonly decisions: SessionJoinDecisionInput[] } {
	const decisions: SessionJoinDecisionInput[] = [];
	return {
		decisions,
		readSessionJoinApproval: async (requestId) => scripts.read(requestId),
		decideSessionJoinApproval: async (input) => {
			decisions.push(input);
			if (scripts.decide === undefined) throw new Error('Unscripted decision');
			return scripts.decide(input, decisions.length);
		},
	};
}

const notLive = async (): Promise<FocusedLiveApprovalRead> => 'not-visible';

async function renderPanel(props: FocusedApprovalPanelProps): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(React.createElement(FocusedApprovalPanel, props));
	});
}

function focusedKind(): string | null {
	return (
		document
			.querySelector('[data-sb-focused-approval]')
			?.getAttribute('data-sb-focused-approval') ?? null
	);
}

function nextMessage(): Promise<void> {
	return new Promise((resolve) => {
		const { port1, port2 } = new MessageChannel();
		port1.addEventListener(
			'message',
			(): void => {
				port1.close();
				port2.close();
				resolve();
			},
			{ once: true },
		);
		port1.start();
		port2.postMessage(null);
	});
}

describe('FocusedApprovalPanel on a plain React root', () => {
	beforeEach(() => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
	});
	afterEach(() => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	});

	it.each(['live', 'unavailable', 'session-join'] as const)(
		'settles an immediate %s read started by the section ref',
		async (expected) => {
			const started = Promise.withResolvers<void>();
			const props: FocusedApprovalPanelProps = {
				focusedApprovalId: focusedId,
				organizationId,
				nextOperationId: () => uuid7('f1'),
				readLiveApproval: async () => {
					started.resolve();
					return expected === 'live' ? 'visible' : 'unavailable';
				},
				...(expected === 'session-join'
					? {
							sessionJoinApprovalPort: scriptedPort({
								read: (requestId) => {
									started.resolve();
									return { kind: 'found', approval: sessionJoin(requestId) };
								},
							}),
						}
					: {}),
			};

			// The island mounts without act, so the read can finish before passive subscriptions.
			root.render(React.createElement(FocusedApprovalPanel, props));
			await started.promise;
			await nextMessage();
			await nextMessage();

			expect(focusedKind()).toBe(expected);
		},
	);

	it('discards a reply after the section has unmounted before applying its status', async () => {
		const started = Promise.withResolvers<void>();
		const held = Promise.withResolvers<SessionJoinApprovalRead>();
		const statusRead = vi.fn();
		const port = scriptedPort({
			read: () => {
				started.resolve();
				return held.promise;
			},
		});
		root.render(
			React.createElement(FocusedApprovalPanel, {
				focusedApprovalId: focusedId,
				organizationId,
				sessionJoinApprovalPort: port,
				readLiveApproval: notLive,
				nextOperationId: () => uuid7('f1'),
			}),
		);
		await started.promise;
		expect(focusedKind()).toBe('loading');
		root.unmount();
		held.resolve({
			kind: 'found',
			approval: {
				...sessionJoin(focusedId),
				get status(): SessionJoinApprovalData['status'] {
					statusRead();
					return 'waiting';
				},
			},
		});
		await nextMessage();

		expect(statusRead).not.toHaveBeenCalled();
		expect(focusedKind()).toBeNull();
	});
});

describe('FocusedApprovalPanel: a live approval follows its latest read', () => {
	it('shows a live approval again when a later Refresh finds it visible', async (): Promise<void> => {
		const answers: FocusedLiveApprovalRead[] = ['visible', 'not-visible', 'visible'];
		let reads = 0;
		const readLiveApproval = async (): Promise<FocusedLiveApprovalRead> => {
			const answer = answers[reads] ?? 'visible';
			reads += 1;
			return answer;
		};
		const props: FocusedApprovalPanelProps = {
			focusedApprovalId: focusedId,
			organizationId,
			readLiveApproval,
			nextOperationId: () => uuid7('f1'),
		};
		await renderPanel({ ...props, refreshToken: 0 });
		await until('live', () => focusedKind() === 'live');
		await renderPanel({ ...props, refreshToken: 1 });
		await until('hidden for now', () => focusedKind() === 'not-visible');
		await renderPanel({ ...props, refreshToken: 2 });
		await until('live again', () => focusedKind() === 'live');

		expect(document.querySelector('[data-sb-focused-approval="live"]')).not.toBeNull();
		expect(document.body.textContent).not.toContain(
			'This approval is shown first in the list below.',
		);
		expect(reads).toBe(3);
	});
});

describe('FocusedApprovalPanel: a Refresh that finds the request gone wins', () => {
	it('keeps the not-visible card when an earlier decision reply arrives after it', async (): Promise<void> => {
		const lateDecision = Promise.withResolvers<SessionJoinDecisionOutcome>();
		let reads = 0;
		const port = scriptedPort({
			read: (requestId) => {
				reads += 1;
				return reads === 1
					? { kind: 'found', approval: sessionJoin(requestId) }
					: { kind: 'not-visible' };
			},
			decide: () => lateDecision.promise,
		});
		const props: FocusedApprovalPanelProps = {
			focusedApprovalId: focusedId,
			organizationId,
			sessionJoinApprovalPort: port,
			readLiveApproval: notLive,
			nextOperationId: () => uuid7('f1'),
		};
		await renderPanel({ ...props, refreshToken: 0 });
		await until('the card', () => focusedKind() === 'session-join');

		await click('Approve join');
		await renderPanel({ ...props, refreshToken: 1 });
		await until('Refresh found it gone', () => focusedKind() === 'not-visible');
		lateDecision.resolve({ kind: 'decided', approval: sessionJoin(focusedId, 'approved') });
		await settle();

		expect(focusedKind()).toBe('not-visible');
		expect(document.querySelector('[data-sb-approval-unavailable]')).not.toBeNull();
		expect(document.querySelector('[data-sb-approval-card]')).toBeNull();
		expect(port.decisions).toHaveLength(1);
	});
});

/** The first read finds the request waiting; the Refresh read is held until the test answers. */
function heldRefresh(): {
	readonly port: ReturnType<typeof scriptedPort>;
	readonly refreshRead: PromiseWithResolvers<SessionJoinApprovalRead>;
	readonly decision: PromiseWithResolvers<SessionJoinDecisionOutcome>;
} {
	const refreshRead = Promise.withResolvers<SessionJoinApprovalRead>();
	const decision = Promise.withResolvers<SessionJoinDecisionOutcome>();
	let reads = 0;
	const port = scriptedPort({
		read: (requestId) => {
			reads += 1;
			return reads === 1
				? { kind: 'found', approval: sessionJoin(requestId) }
				: refreshRead.promise;
		},
		decide: () => decision.promise,
	});
	return { port, refreshRead, decision };
}

async function decideThenRefresh(port: SessionJoinApprovalPort): Promise<void> {
	const props: FocusedApprovalPanelProps = {
		focusedApprovalId: focusedId,
		organizationId,
		sessionJoinApprovalPort: port,
		readLiveApproval: notLive,
		nextOperationId: () => uuid7('f1'),
	};
	await renderPanel({ ...props, refreshToken: 0 });
	await until('the card', () => focusedKind() === 'session-join');
	await click('Approve join');
	await renderPanel({ ...props, refreshToken: 1 });
}

describe('FocusedApprovalPanel: a decision outranks an older Refresh read', () => {
	it('keeps the not-visible card when an older Refresh read later finds it', async (): Promise<void> => {
		const { port, refreshRead, decision } = heldRefresh();
		await decideThenRefresh(port);

		decision.resolve({ kind: 'not-visible' });
		await until('the decision found it gone', () => focusedKind() === 'not-visible');
		refreshRead.resolve({ kind: 'found', approval: sessionJoin(focusedId) });
		await settle();

		expect(focusedKind()).toBe('not-visible');
		expect(document.querySelector('[data-sb-approval-unavailable]')).not.toBeNull();
		expect(document.querySelector('[data-sb-approval-card]')).toBeNull();
	});

	it('keeps the approved card when an older Refresh read later says waiting', async (): Promise<void> => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const { port, refreshRead, decision } = heldRefresh();
			await decideThenRefresh(port);

			decision.resolve({ kind: 'decided', approval: sessionJoin(focusedId, 'approved') });
			await until(
				'approved',
				() =>
					document.querySelector('[data-confirm-state="confirmed"]')?.textContent === 'Approved',
			);
			refreshRead.resolve({ kind: 'found', approval: sessionJoin(focusedId) });
			await settle();
			React.act(() => {
				vi.advanceTimersByTime(400);
			});
			React.act(() => {
				vi.advanceTimersByTime(300);
			});

			const card = document.querySelector('[data-sb-approval-card]');
			expect(card?.getAttribute('data-sb-approval-status')).toBe('approved');
			const decisionButtons = Array.from(card?.querySelectorAll('button') ?? []).filter((button) =>
				/^(?:Approve(?: join)?|Decline)$/u.test(button.textContent?.trim() ?? ''),
			);
			expect(decisionButtons).toHaveLength(0);
			const details = card?.querySelector('button[aria-expanded]');
			expect(details?.textContent).toContain('Details');
			expect(details?.getAttribute('aria-expanded')).toBe('false');
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('FocusedApprovalPanel: durable session_join approvals (D118)', () => {
	it('approves with one tap and resends the same operation after no answer', async (): Promise<void> => {
		const port = scriptedPort({
			read: () => ({ kind: 'found', approval: sessionJoin(focusedId) }),
			decide: (input, attempt) =>
				attempt === 1
					? { kind: 'unavailable' }
					: { kind: 'decided', approval: sessionJoin(input.requestId, 'approved') },
		});
		const nextOperationId = vi.fn((): string => uuid7('f1'));
		await renderPanel({
			focusedApprovalId: focusedId,
			organizationId,
			sessionJoinApprovalPort: port,
			readLiveApproval: notLive,
			nextOperationId,
		});
		await until('the card', () => focusedKind() === 'session-join');
		expect(document.querySelector('a[href="/approvals"]')?.textContent).toBe(
			'Back to all approvals',
		);

		await click('Approve join');
		await until('no answer', () =>
			(document.querySelector('[data-sb-focused-approval-notice]')?.textContent ?? '').includes(
				'safe to send again',
			),
		);
		await click('Approve join');
		await until(
			'approved',
			() =>
				document
					.querySelector('[data-sb-approval-card]')
					?.getAttribute('data-sb-approval-status') === 'approved',
		);

		expect(port.decisions).toEqual([
			{ operationId: uuid7('f1'), requestId: focusedId, decision: 'approve' },
			{ operationId: uuid7('f1'), requestId: focusedId, decision: 'approve' },
		]);
		expect(nextOperationId).toHaveBeenCalledOnce();
		// D121: no second-factor step-up anywhere on the way.
		expect(document.getElementById('step-up')).toBeNull();
		expect(document.querySelector('[data-sb-focused-approval-notice]')).toBeNull();
	});

	it('shows the same not-visible card for a hidden and an unknown request', async (): Promise<void> => {
		const port = scriptedPort({ read: () => ({ kind: 'not-visible' }) });
		const readLiveApproval = vi.fn(notLive);
		async function unavailableCard(requestId: string): Promise<string> {
			await renderPanel({
				focusedApprovalId: requestId,
				organizationId,
				sessionJoinApprovalPort: port,
				readLiveApproval,
				nextOperationId: () => uuid7('f1'),
			});
			await until('not visible', () => focusedKind() === 'not-visible');
			return document.querySelector('[data-sb-focused-approval]')?.innerHTML ?? '';
		}
		const hidden = await unavailableCard(focusedId);
		const unknown = await unavailableCard(otherId);

		expect(document.querySelector('[data-sb-approval-unavailable]')?.textContent).toContain(
			'Request not found or no longer visible',
		);
		expect(hidden).toBe(unknown);
		expect(hidden).not.toContain(focusedId);
		expect(document.querySelector('[data-sb-focused-approval-unavailable]')).toBeNull();
		expect(readLiveApproval).toHaveBeenCalledWith(otherId);
	});

	it('shows no answer as its own retryable state, never as not visible', async (): Promise<void> => {
		let reads = 0;
		const port = scriptedPort({
			read: (requestId) => {
				reads += 1;
				return reads === 1
					? { kind: 'unavailable' }
					: { kind: 'found', approval: sessionJoin(requestId) };
			},
		});
		await renderPanel({
			focusedApprovalId: focusedId,
			organizationId,
			sessionJoinApprovalPort: port,
			readLiveApproval: notLive,
			nextOperationId: () => uuid7('f1'),
		});
		await until('unavailable', () => focusedKind() === 'unavailable');

		expect(document.querySelector('[data-sb-focused-approval-unavailable]')).not.toBeNull();
		expect(document.querySelector('[data-sb-approval-unavailable]')).toBeNull();

		await click('Try again');
		await until('found on retry', () => focusedKind() === 'session-join');
		expect(reads).toBe(2);
	});

	it('focuses a live approval when the ID is not a durable one', async (): Promise<void> => {
		const port = scriptedPort({ read: () => ({ kind: 'not-visible' }) });
		await renderPanel({
			focusedApprovalId: focusedId,
			organizationId,
			sessionJoinApprovalPort: port,
			readLiveApproval: async (): Promise<FocusedLiveApprovalRead> => 'visible',
			nextOperationId: () => uuid7('f1'),
		});
		await until('live', () => focusedKind() === 'live');

		expect(document.querySelector('[data-sb-focused-approval="live"]')).not.toBeNull();
		expect(document.body.textContent).not.toContain(
			'This approval is shown first in the list below.',
		);
		expect(document.querySelector('[data-sb-approval-card]')).toBeNull();
	});

	it("drops an earlier focus's late answer once the focused ID changed", async (): Promise<void> => {
		const firstRead = Promise.withResolvers<SessionJoinApprovalRead>();
		const port = scriptedPort({
			read: (requestId) =>
				requestId === focusedId
					? firstRead.promise
					: { kind: 'found', approval: sessionJoin(requestId) },
		});
		const base = {
			organizationId,
			sessionJoinApprovalPort: port,
			readLiveApproval: notLive,
			nextOperationId: (): string => uuid7('f1'),
		};
		await renderPanel({ ...base, focusedApprovalId: focusedId });
		await renderPanel({ ...base, focusedApprovalId: otherId });
		await until('the newer focus', () => focusedKind() === 'session-join');
		firstRead.resolve({ kind: 'found', approval: sessionJoin(focusedId) });
		await settle();

		expect(
			document.querySelector('[data-sb-approval-card]')?.getAttribute('data-sb-approval-card'),
		).toBe(otherId);
	});
});
