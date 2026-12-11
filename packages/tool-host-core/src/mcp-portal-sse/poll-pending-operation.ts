import {
	approvalWaitHeartbeatIntervalMs,
	approvalWaitPollIntervalMs,
	type ApprovalWaitEvent,
	type PollPendingOperationProps,
} from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';

/**
 * The approval-wait loop as a pull-driven event source: each `next()` sleeps on the injected
 * clock until the next heartbeat or poll is due, polls the decision when due, and returns the
 * next heartbeat or the final event. Nothing advances until the consumer asks, so a stream that
 * stops reading (or aborts) stops polling.
 */
interface ApprovalWaitCursor {
	readonly startMs: number;
	readonly nextHeartbeatMs: number;
	readonly nextPollMs: number;
	readonly heartbeatCount: number;
}

interface ApprovalWaitStep {
	readonly event: ApprovalWaitEvent;
	readonly cursor: ApprovalWaitCursor;
}

export interface ApprovalWaitEvents {
	next(): Promise<IteratorResult<ApprovalWaitEvent, undefined>>;
	[Symbol.asyncIterator](): ApprovalWaitEvents;
}

async function advanceApprovalWait(
	props: PollPendingOperationProps,
	cursor: ApprovalWaitCursor,
): Promise<ApprovalWaitStep> {
	const heartbeatIntervalMs = props.heartbeatIntervalMs ?? approvalWaitHeartbeatIntervalMs;
	const pollIntervalMs = props.pollIntervalMs ?? approvalWaitPollIntervalMs;
	if (props.signal.aborted) {
		return { event: { kind: 'aborted' }, cursor };
	}
	if (props.clock.nowMs() >= props.waitDeadlineMs) {
		return {
			event: { kind: 'wait_expired', elapsedMs: props.clock.nowMs() - cursor.startMs },
			cursor,
		};
	}
	const wakeAtMs = Math.min(cursor.nextHeartbeatMs, cursor.nextPollMs, props.waitDeadlineMs);
	if ((await props.clock.sleepUntil(wakeAtMs, props.signal)) === 'aborted') {
		return { event: { kind: 'aborted' }, cursor };
	}
	const nowMs = props.clock.nowMs();
	let next = cursor;
	if (nowMs >= cursor.nextPollMs) {
		const answer = await props.pollDecision({
			operationId: props.operationId,
			pollCapability: props.pollCapability,
			signal: props.signal,
		});
		next = { ...next, nextPollMs: nowMs + pollIntervalMs };
		if (props.signal.aborted) {
			return { event: { kind: 'aborted' }, cursor: next };
		}
		if (answer.decision !== 'pending') {
			return {
				event: { kind: 'decided', decision: answer, elapsedMs: nowMs - cursor.startMs },
				cursor: next,
			};
		}
	}
	if (nowMs >= next.nextHeartbeatMs) {
		const scheduled = next.nextHeartbeatMs + heartbeatIntervalMs;
		const heartbeatCount = next.heartbeatCount + 1;
		return {
			event: { kind: 'heartbeat', sequence: heartbeatCount, elapsedMs: nowMs - cursor.startMs },
			cursor: {
				...next,
				heartbeatCount,
				nextHeartbeatMs: scheduled > nowMs ? scheduled : nowMs + heartbeatIntervalMs,
			},
		};
	}
	// Only a poll came due; at most one heartbeat interval of polls passes before an event.
	return await advanceApprovalWait(props, next);
}

/** Starts a wait at the clock's current time; the first poll and heartbeat are one interval out. */
export function pollPendingOperation(props: PollPendingOperationProps): ApprovalWaitEvents {
	const startMs = props.clock.nowMs();
	let cursor: ApprovalWaitCursor = {
		startMs,
		nextHeartbeatMs: startMs + (props.heartbeatIntervalMs ?? approvalWaitHeartbeatIntervalMs),
		nextPollMs: startMs + (props.pollIntervalMs ?? approvalWaitPollIntervalMs),
		heartbeatCount: 0,
	};
	let finished = false;
	const events: ApprovalWaitEvents = {
		async next(): Promise<IteratorResult<ApprovalWaitEvent, undefined>> {
			if (finished) {
				return { done: true, value: undefined };
			}
			const step = await advanceApprovalWait(props, cursor);
			cursor = step.cursor;
			finished = step.event.kind !== 'heartbeat';
			return { done: false, value: step.event };
		},
		[Symbol.asyncIterator](): ApprovalWaitEvents {
			return events;
		},
	};
	return events;
}
