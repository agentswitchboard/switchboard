import { describe, expect, it } from 'vitest';

import type {
	ApprovalPollDecision,
	ApprovalWaitClock,
	PollDecisionRequest,
} from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';
import { createApprovalWaitSseStream } from '#tool-host-core/mcp-portal-sse/approval-wait-sse-stream';

/** Virtual time: each sleep jumps the clock to its target, so a 6-minute wait runs instantly. */
class VirtualApprovalWaitClock implements ApprovalWaitClock {
	private currentMs = 0;

	nowMs(): number {
		return this.currentMs;
	}

	async sleepUntil(targetMs: number, signal: AbortSignal): Promise<'elapsed' | 'aborted'> {
		if (signal.aborted) return 'aborted';
		this.currentMs = Math.max(this.currentMs, targetMs);
		return 'elapsed';
	}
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
			{
				jsonrpc: '2.0',
				id: 'call-7',
				result: { content: [{ type: 'text', text: 'issue created' }] },
			},
		]);
		expect(decisions.polls.map((poll) => poll.atMs)).toEqual([
			3_000, 6_000, 9_000, 12_000, 15_000, 18_000, 21_000, 24_000, 27_000, 30_000, 33_000, 36_000,
			39_000, 42_000, 45_000, 48_000,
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
		expect(heartbeats).toHaveLength(24);
		expect(heartbeats.at(-1)).toEqual(progressFrame(24, 360));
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
		expect(pollsBeforeDisconnect).toBe(5);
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
