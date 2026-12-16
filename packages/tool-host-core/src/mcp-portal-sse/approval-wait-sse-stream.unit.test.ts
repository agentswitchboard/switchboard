import { describe, expect, it } from 'vitest';

import type {
	ApprovalPollDecision,
	ApprovalWaitClock,
	PollDecisionRequest,
} from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';
import { createApprovalWaitSseStream } from '#tool-host-core/mcp-portal-sse/approval-wait-sse-stream';
import { pollPendingOperation } from '#tool-host-core/mcp-portal-sse/poll-pending-operation';

async function yieldToSettledWork(remainingTurns: number): Promise<void> {
	if (remainingTurns === 0) return;
	await Promise.resolve();
	await yieldToSettledWork(remainingTurns - 1);
}

/**
 * Virtual time: each sleep jumps the clock to its target, so a 6-minute wait runs instantly.
 * Before jumping it lets already-answered work settle, as milliseconds would on a real clock.
 */
class VirtualApprovalWaitClock implements ApprovalWaitClock {
	private currentMs = 0;

	nowMs(): number {
		return this.currentMs;
	}

	async sleepUntil(targetMs: number, signal: AbortSignal): Promise<'elapsed' | 'aborted'> {
		await yieldToSettledWork(10);
		if (signal.aborted) return 'aborted';
		this.currentMs = Math.max(this.currentMs, targetMs);
		return 'elapsed';
	}
}

interface PendingSleep {
	readonly targetMs: number;
	readonly wake: (outcome: 'elapsed' | 'aborted') => void;
}

/**
 * Hand-driven time: sleeps resolve only when the test advances past their target, and
 * `nextSleep()` is a barrier that resolves when the wait starts its next sleep (with its target).
 */
class ManualApprovalWaitClock implements ApprovalWaitClock {
	private currentMs = 0;
	private pendingSleeps: PendingSleep[] = [];
	private unclaimedSleepTargets: number[] = [];
	private sleepClaimants: ((targetMs: number) => void)[] = [];

	nowMs(): number {
		return this.currentMs;
	}

	sleepUntil(targetMs: number, signal: AbortSignal): Promise<'elapsed' | 'aborted'> {
		if (signal.aborted) return Promise.resolve('aborted');
		return new Promise((resolve) => {
			this.pendingSleeps.push({ targetMs, wake: resolve });
			signal.addEventListener('abort', () => resolve('aborted'), { once: true });
			const claimant = this.sleepClaimants.shift();
			if (claimant === undefined) this.unclaimedSleepTargets.push(targetMs);
			else claimant(targetMs);
		});
	}

	nextSleep(): Promise<number> {
		const registered = this.unclaimedSleepTargets.shift();
		if (registered !== undefined) return Promise.resolve(registered);
		return new Promise((resolve) => {
			this.sleepClaimants.push(resolve);
		});
	}

	/** Moves time forward and wakes every sleep due by then. */
	advanceTo(targetMs: number): void {
		this.currentMs = targetMs;
		const due = this.pendingSleeps.filter((sleep) => sleep.targetMs <= targetMs);
		this.pendingSleeps = this.pendingSleeps.filter((sleep) => sleep.targetMs > targetMs);
		for (const sleep of due) sleep.wake('elapsed');
	}

	/** Moves time forward without waking anyone, as when a slow reply arrives late. */
	moveWithoutWaking(targetMs: number): void {
		this.currentMs = targetMs;
	}
}

/** A decision port whose answers are held until the test releases them. */
function heldDecisions(clock: ApprovalWaitClock): {
	startedAtMs: number[];
	release: (decision: ApprovalPollDecision) => void;
	pollDecision: (request: PollDecisionRequest) => Promise<ApprovalPollDecision>;
} {
	const startedAtMs: number[] = [];
	const answers: ((decision: ApprovalPollDecision) => void)[] = [];
	return {
		startedAtMs,
		release: (decision) => {
			answers.shift()?.(decision);
		},
		pollDecision: async () =>
			await new Promise<ApprovalPollDecision>((resolve) => {
				startedAtMs.push(clock.nowMs());
				answers.push(resolve);
			}),
	};
}

function decodeSseChunk(
	chunk: { readonly done: true } | { readonly done: false; readonly value: Uint8Array },
): unknown {
	if (chunk.done) return 'stream-closed';
	const frame = new TextDecoder().decode(chunk.value);
	const data = frame.split('\n').find((line) => line.startsWith('data: '));
	const message: unknown = JSON.parse(data?.slice('data: '.length) ?? 'null');
	return message;
}

interface RecordedPoll {
	readonly atMs: number;
	readonly request: Omit<PollDecisionRequest, 'signal'>;
}

function scriptedDecisions(
	clock: VirtualApprovalWaitClock,
	decideAt: (nowMs: number) => ApprovalPollDecision,
): {
	polls: RecordedPoll[];
	pollDecision: (request: PollDecisionRequest) => Promise<ApprovalPollDecision>;
} {
	const polls: RecordedPoll[] = [];
	return {
		polls,
		pollDecision: async (request) => {
			const { signal: _signal, ...withoutSignal } = request;
			polls.push({ atMs: clock.nowMs(), request: withoutSignal });
			return decideAt(clock.nowMs());
		},
	};
}

async function readSseMessages(stream: ReadableStream<Uint8Array>): Promise<readonly unknown[]> {
	const text = await new Response(stream).text();
	return text
		.split('\n\n')
		.filter((frame) => frame.length > 0)
		.map((frame): unknown => {
			const data = frame.split('\n').find((line) => line.startsWith('data: '));
			expect(frame.startsWith('event: message\n')).toBe(true);
			const message: unknown = JSON.parse(data?.slice('data: '.length) ?? 'null');
			return message;
		});
}

const baseProps = {
	requestId: 'call-7',
	progressToken: 'progress-7',
	operationId: 'operation-1',
	pollCapability: 'pcv1.2.sealed-capability',
	waitDeadlineMs: 900_000,
};

function progressFrame(sequence: number, seconds: number): unknown {
	return {
		jsonrpc: '2.0',
		method: 'notifications/progress',
		params: {
			progressToken: 'progress-7',
			progress: sequence,
			message: `Waiting for approval (${seconds}s)`,
		},
	};
}

describe('createApprovalWaitSseStream', () => {
	it.each(['rejected', 'thrown'] as const)(
		'backs off identically after %s polls',
		async (failure) => {
			const clock = new VirtualApprovalWaitClock();
			const pollTimes: number[] = [];
			const messages = await readSseMessages(
				createApprovalWaitSseStream({
					...baseProps,
					clock,
					pollDecision: () => {
						pollTimes.push(clock.nowMs());
						if (pollTimes.length === 5)
							return Promise.resolve({ decision: 'completed', result: { content: [] } });
						if (failure === 'thrown') throw new Error('controlled poll failure');
						return Promise.reject(new Error('controlled poll failure'));
					},
				}),
			);
			expect(pollTimes).toEqual([3_000, 9_000, 21_000, 45_000, 75_000]);
			expect(messages.at(-1)).toEqual({ jsonrpc: '2.0', id: 'call-7', result: { content: [] } });
		},
	);

	it.each([
		{ options: { pollIntervalMs: 10_000 }, readyAt: 30_000, expected: [10_000, 20_000, 30_000] },
		{
			options: { maxPollIntervalMs: 6000 },
			readyAt: 20_000,
			expected: [3000, 9000, 15_000, 21_000],
		},
		{
			options: { pollIntervalMs: 10_000, maxPollIntervalMs: 1000 },
			readyAt: 30_000,
			expected: [10_000, 20_000, 30_000],
		},
		{ options: {}, readyAt: 100_000, expected: [3000, 9000, 21_000, 45_000, 75_000, 105_000] },
	])(
		'keeps configured cadence and observes decisions within the bound: $options',
		async ({ options, readyAt, expected }) => {
			const clock = new VirtualApprovalWaitClock();
			const decisions = scriptedDecisions(clock, (nowMs) =>
				nowMs >= readyAt
					? { decision: 'completed', result: { content: [] } }
					: { decision: 'pending' },
			);
			await readSseMessages(
				createApprovalWaitSseStream({
					...baseProps,
					...options,
					clock,
					pollDecision: decisions.pollDecision,
				}),
			);
			expect(decisions.polls.map((poll) => poll.atMs)).toEqual(expected);
			expect(clock.nowMs() - readyAt).toBeLessThanOrEqual(30_000);
		},
	);

	it.each([0, -1, Infinity, NaN])(
		'rejects invalid poll intervals %s before polling',
		(interval) => {
			const props = {
				...baseProps,
				clock: new VirtualApprovalWaitClock(),
				signal: new AbortController().signal,
				pollDecision: async (): Promise<ApprovalPollDecision> => ({ decision: 'pending' }),
			};
			expect(() => pollPendingOperation({ ...props, pollIntervalMs: interval })).toThrow();
			expect(() => pollPendingOperation({ ...props, maxPollIntervalMs: interval })).toThrow();
		},
	);

	it('emits notifications/progress every 15s and then the approved tool result on the original request', async () => {
		// Arrange
		const clock = new VirtualApprovalWaitClock();
		const decisions = scriptedDecisions(clock, (nowMs) =>
			nowMs >= 47_000
				? { decision: 'completed', result: { content: [{ type: 'text', text: 'issue created' }] } }
				: { decision: 'pending' },
		);

		// Act
		const messages = await readSseMessages(
			createApprovalWaitSseStream({ ...baseProps, clock, pollDecision: decisions.pollDecision }),
		);

		// Assert
		expect(messages).toEqual([
			progressFrame(1, 15),
			progressFrame(2, 30),
			progressFrame(3, 45),
			progressFrame(4, 60),
			progressFrame(5, 75),
			{
				jsonrpc: '2.0',
				id: 'call-7',
				result: { content: [{ type: 'text', text: 'issue created' }] },
			},
		]);
		expect(decisions.polls.map((poll) => poll.atMs)).toEqual([
			3_000, 9_000, 21_000, 45_000, 75_000,
		]);
	});

	it('survives a 360s wait past the caller JWT’s 300s expiry by polling only with the poll capability', async () => {
		// Arrange
		const callerJwtExpiresAtMs = 300_000;
		const clock = new VirtualApprovalWaitClock();
		const decisions = scriptedDecisions(clock, (nowMs) =>
			nowMs >= 361_000
				? { decision: 'completed', result: { content: [] } }
				: { decision: 'pending' },
		);

		// Act
		const messages = await readSseMessages(
			createApprovalWaitSseStream({ ...baseProps, clock, pollDecision: decisions.pollDecision }),
		);

		// Assert
		const heartbeats = messages.slice(0, -1);
		expect(heartbeats).toHaveLength(25);
		expect(heartbeats.at(-1)).toEqual(progressFrame(25, 375));
		expect(decisions.polls.map((poll) => poll.atMs)).toEqual([
			3_000, 9_000, 21_000, 45_000, 75_000, 105_000, 135_000, 165_000, 195_000, 225_000, 255_000,
			285_000, 315_000, 345_000, 375_000,
		]);
		expect(messages.at(-1)).toEqual({ jsonrpc: '2.0', id: 'call-7', result: { content: [] } });
		expect(
			decisions.polls.filter((poll) => poll.atMs > callerJwtExpiresAtMs).length,
		).toBeGreaterThan(0);
		expect(new Set(decisions.polls.map((poll) => JSON.stringify(poll.request)))).toEqual(
			new Set([
				JSON.stringify({ operationId: 'operation-1', pollCapability: 'pcv1.2.sealed-capability' }),
			]),
		);
	});

	it.each([
		[
			'not_dispatched (declined)',
			{ decision: 'not_dispatched', reason: 'declined' },
			{
				code: -32010,
				message: 'Tool call was not dispatched',
				data: { operationId: 'operation-1', reason: 'declined' },
			},
		],
		[
			'ambiguous',
			{ decision: 'ambiguous', reason: 'operation-may-have-dispatched' },
			{
				code: -32011,
				message: 'Tool call outcome is ambiguous',
				data: { operationId: 'operation-1', reason: 'operation-may-have-dispatched' },
			},
		],
		[
			'refused (membership revoked)',
			{ decision: 'refused', reason: 'membership_revoked' },
			{
				code: -32012,
				message: 'Approval wait refused',
				data: { operationId: 'operation-1', reason: 'membership_revoked' },
			},
		],
	] as const)(
		'closes cleanly with one JSON-RPC error on %s and polls no more',
		async (_label, decision, error) => {
			// Arrange
			const clock = new VirtualApprovalWaitClock();
			const decisions = scriptedDecisions(clock, (nowMs) =>
				nowMs >= 20_000 ? decision : { decision: 'pending' },
			);

			// Act
			const messages = await readSseMessages(
				createApprovalWaitSseStream({ ...baseProps, clock, pollDecision: decisions.pollDecision }),
			);

			// Assert
			expect(messages).toEqual([progressFrame(1, 15), { jsonrpc: '2.0', id: 'call-7', error }]);
			expect(decisions.polls.at(-1)?.atMs).toBe(21_000);
		},
	);

	it('ends with a wait-expired error at the capability deadline', async () => {
		// Arrange
		const clock = new VirtualApprovalWaitClock();
		const decisions = scriptedDecisions(clock, () => ({ decision: 'pending' }));

		// Act
		const messages = await readSseMessages(
			createApprovalWaitSseStream({
				...baseProps,
				waitDeadlineMs: 31_000,
				clock,
				pollDecision: decisions.pollDecision,
			}),
		);

		// Assert
		expect(messages).toEqual([
			progressFrame(1, 15),
			progressFrame(2, 30),
			{
				jsonrpc: '2.0',
				id: 'call-7',
				error: {
					code: -32013,
					message: 'Approval wait expired',
					data: { operationId: 'operation-1' },
				},
			},
		]);
		expect(clock.nowMs()).toBe(31_000);
	});

	it('stops polling as soon as the client disconnects', async () => {
		// Arrange
		const clock = new VirtualApprovalWaitClock();
		const clientRequest = new AbortController();
		const decisions = scriptedDecisions(clock, () => ({ decision: 'pending' }));
		const reader = createApprovalWaitSseStream({
			...baseProps,
			clock,
			pollDecision: decisions.pollDecision,
			clientSignal: clientRequest.signal,
		}).getReader();
		await reader.read();
		const pollsBeforeDisconnect = decisions.polls.length;

		// Act
		clientRequest.abort();
		const afterDisconnect = await reader.read();

		// Assert
		expect(pollsBeforeDisconnect).toBe(2);
		expect(afterDisconnect).toEqual({ done: true, value: undefined });
		expect(decisions.polls).toHaveLength(pollsBeforeDisconnect);
	});

	it('stops polling when the consumer cancels the stream', async () => {
		// Arrange
		const clock = new VirtualApprovalWaitClock();
		const decisions = scriptedDecisions(clock, () => ({ decision: 'pending' }));
		const reader = createApprovalWaitSseStream({
			...baseProps,
			clock,
			pollDecision: decisions.pollDecision,
		}).getReader();
		await reader.read();
		const pollsBeforeCancel = decisions.polls.length;

		// Act
		await reader.cancel();

		// Assert
		expect(decisions.polls).toHaveLength(pollsBeforeCancel);
		expect(clock.nowMs()).toBe(15_000);
	});
});

describe('approval wait while a decision poll is held', () => {
	const completed: ApprovalPollDecision = { decision: 'completed', result: { content: [] } };

	it('keeps the 15s heartbeat on schedule during a 17s poll and then delivers the released result', async () => {
		// Arrange
		const clock = new ManualApprovalWaitClock();
		const held = heldDecisions(clock);
		const reader = createApprovalWaitSseStream({
			...baseProps,
			clock,
			pollDecision: held.pollDecision,
		}).getReader();
		const firstRead = reader.read();
		expect(await clock.nextSleep()).toBe(3_000);
		clock.advanceTo(3_000);
		expect(await clock.nextSleep()).toBe(15_000);

		// Act: the poll started at 3s is still outstanding when the 15s heartbeat falls due.
		clock.advanceTo(15_000);
		const heartbeatWhileHeld = decodeSseChunk(await firstRead);
		const secondRead = reader.read();
		expect(await clock.nextSleep()).toBe(30_000);
		clock.advanceTo(20_000);
		held.release(completed);
		const released = decodeSseChunk(await secondRead);
		const afterResult = decodeSseChunk(await reader.read());

		// Assert
		expect(heartbeatWhileHeld).toEqual(progressFrame(1, 15));
		expect(released).toEqual({ jsonrpc: '2.0', id: 'call-7', result: { content: [] } });
		expect(afterResult).toBe('stream-closed');
		expect(held.startedAtMs).toEqual([3_000]);
	});

	it('expires at the deadline while a poll is held and ignores the late terminal reply', async () => {
		// Arrange
		const clock = new ManualApprovalWaitClock();
		const held = heldDecisions(clock);
		const reader = createApprovalWaitSseStream({
			...baseProps,
			waitDeadlineMs: 31_000,
			clock,
			pollDecision: held.pollDecision,
		}).getReader();

		// Act
		const firstRead = reader.read();
		expect(await clock.nextSleep()).toBe(3_000);
		clock.advanceTo(3_000);
		expect(await clock.nextSleep()).toBe(15_000);
		clock.advanceTo(15_000);
		const firstHeartbeat = decodeSseChunk(await firstRead);
		const secondRead = reader.read();
		expect(await clock.nextSleep()).toBe(30_000);
		clock.advanceTo(30_000);
		const secondHeartbeat = decodeSseChunk(await secondRead);
		const thirdRead = reader.read();
		expect(await clock.nextSleep()).toBe(31_000);
		clock.advanceTo(31_000);
		const atDeadline = decodeSseChunk(await thirdRead);
		held.release(completed);
		const afterLateReply = decodeSseChunk(await reader.read());

		// Assert
		expect([firstHeartbeat, secondHeartbeat]).toEqual([progressFrame(1, 15), progressFrame(2, 30)]);
		expect(atDeadline).toEqual({
			jsonrpc: '2.0',
			id: 'call-7',
			error: {
				code: -32013,
				message: 'Approval wait expired',
				data: { operationId: 'operation-1' },
			},
		});
		expect(afterLateReply).toBe('stream-closed');
		expect(held.startedAtMs).toEqual([3_000]);
	});

	it('reports wait_expired, not the decision, when the held reply itself lands after the deadline', async () => {
		// Arrange
		const clock = new ManualApprovalWaitClock();
		const held = heldDecisions(clock);
		const events = pollPendingOperation({
			operationId: 'operation-1',
			pollCapability: 'pcv1.2.sealed-capability',
			pollDecision: held.pollDecision,
			clock,
			signal: new AbortController().signal,
			waitDeadlineMs: 31_000,
		});
		const nextEvent = events.next();
		expect(await clock.nextSleep()).toBe(3_000);
		clock.advanceTo(3_000);
		expect(await clock.nextSleep()).toBe(15_000);

		// Act: the reply arrives at 40s without any scheduled wake having fired.
		clock.moveWithoutWaking(40_000);
		held.release(completed);
		const event = await nextEvent;
		const afterwards = await events.next();

		// Assert
		expect(event).toEqual({ done: false, value: { kind: 'wait_expired', elapsedMs: 40_000 } });
		expect(afterwards).toEqual({ done: true, value: undefined });
	});

	it('ends immediately with no late result when the client disconnects during a held poll', async () => {
		// Arrange
		const clock = new ManualApprovalWaitClock();
		const held = heldDecisions(clock);
		const clientRequest = new AbortController();
		const reader = createApprovalWaitSseStream({
			...baseProps,
			clock,
			pollDecision: held.pollDecision,
			clientSignal: clientRequest.signal,
		}).getReader();
		const pendingRead = reader.read();
		expect(await clock.nextSleep()).toBe(3_000);
		clock.advanceTo(3_000);
		expect(await clock.nextSleep()).toBe(15_000);

		// Act
		clientRequest.abort();
		const afterDisconnect = decodeSseChunk(await pendingRead);
		held.release(completed);
		const afterLateReply = decodeSseChunk(await reader.read());

		// Assert
		expect(afterDisconnect).toBe('stream-closed');
		expect(afterLateReply).toBe('stream-closed');
		expect(held.startedAtMs).toEqual([3_000]);
		expect(clock.nowMs()).toBe(3_000);
	});

	it('ends the wait once, without retrying, when the clock aborts a sleep the wait did not cancel', async () => {
		// Arrange: a clock whose transport fails (as a cancelled workerd subrequest does) while the
		// wait's own signal is never aborted.
		// A retry (a second sleep) jumps to the deadline, so a regressed loop ends `wait_expired`
		// with two sleeps recorded instead of spinning.
		const sleepTargets: number[] = [];
		let currentMs = 0;
		const failingClock: ApprovalWaitClock = {
			nowMs: () => currentMs,
			sleepUntil: async (targetMs) => {
				sleepTargets.push(targetMs);
				if (sleepTargets.length === 1) return 'aborted';
				currentMs = 900_000;
				return 'elapsed';
			},
		};
		const waitSignal = new AbortController().signal;
		const events = pollPendingOperation({
			operationId: 'operation-1',
			pollCapability: 'pcv1.2.sealed-capability',
			pollDecision: async () => ({ decision: 'pending' }),
			clock: failingClock,
			signal: waitSignal,
			waitDeadlineMs: 900_000,
		});

		// Act
		const event = await events.next();
		const afterwards = await events.next();

		// Assert
		expect(event).toEqual({ done: false, value: { kind: 'aborted' } });
		expect(afterwards).toEqual({ done: true, value: undefined });
		expect(sleepTargets).toEqual([3_000]);
		expect(waitSignal.aborted).toBe(false);
	});

	it('ends without writing to the stream when the consumer cancels during a held poll', async () => {
		// Arrange
		const clock = new ManualApprovalWaitClock();
		const held = heldDecisions(clock);
		const reader = createApprovalWaitSseStream({
			...baseProps,
			clock,
			pollDecision: held.pollDecision,
		}).getReader();
		const pendingRead = reader.read();
		expect(await clock.nextSleep()).toBe(3_000);
		clock.advanceTo(3_000);
		expect(await clock.nextSleep()).toBe(15_000);

		// Act
		await reader.cancel();
		const cancelledRead = decodeSseChunk(await pendingRead);
		held.release(completed);
		clock.advanceTo(15_000);

		// Assert
		expect(cancelledRead).toBe('stream-closed');
		expect(held.startedAtMs).toEqual([3_000]);
	});
});
