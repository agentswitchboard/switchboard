import { z } from 'zod';

import {
	approvalWaitHeartbeatIntervalMs,
	approvalWaitPollIntervalMs,
	approvalWaitMaxPollIntervalMs,
	type ApprovalPollDecision,
	type ApprovalWaitEvent,
	type PollPendingOperationProps,
} from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';

/**
 * The approval-wait loop as a pull-driven event source: each `next()` advances the wait until
 * it has one event to report (a heartbeat or the final outcome). Nothing advances until the
 * consumer asks, so a stream that stops reading (or aborts) stops polling.
 *
 * A decision poll runs concurrently with the schedule: while one is outstanding the loop keeps
 * waking for heartbeats and for the wait deadline, and the abort signal ends the wait at once.
 * A slow poll therefore never delays a heartbeat or extends the wait, and an answer that lands
 * at or after `waitDeadlineMs` (or after abort) is discarded rather than reported.
 */
interface ApprovalWaitSchedule {
	readonly startMs: number;
	readonly nextHeartbeatMs: number;
	readonly nextPollMs: number;
	readonly heartbeatCount: number;
	readonly currentPollIntervalMs: number;
}

type ApprovalWaitWake =
	| { readonly kind: 'clock'; readonly sleep: 'elapsed' | 'aborted' }
	| { readonly kind: 'polled'; readonly answer: ApprovalPollDecision }
	| { readonly kind: 'aborted' };

export interface ApprovalWaitEvents {
	next(): Promise<IteratorResult<ApprovalWaitEvent, undefined>>;
	[Symbol.asyncIterator](): ApprovalWaitEvents;
}

function abortedWake(signal: AbortSignal): Promise<ApprovalWaitWake> {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve({ kind: 'aborted' });
			return;
		}
		signal.addEventListener(
			'abort',
			() => {
				resolve({ kind: 'aborted' });
			},
			{ once: true },
		);
	});
}

/** Starts a wait at the clock's current time; the first poll and heartbeat are one interval out. */
export function pollPendingOperation(props: PollPendingOperationProps): ApprovalWaitEvents {
	const heartbeatIntervalMs = props.heartbeatIntervalMs ?? approvalWaitHeartbeatIntervalMs;
	const pollIntervalMs = z
		.number()
		.positive()
		.finite()
		.parse(props.pollIntervalMs ?? approvalWaitPollIntervalMs);
	const maxPollIntervalMs = Math.max(
		pollIntervalMs,
		z
			.number()
			.positive()
			.finite()
			.parse(
				props.maxPollIntervalMs ??
					(props.pollIntervalMs === undefined ? approvalWaitMaxPollIntervalMs : pollIntervalMs),
			),
	);
	const startMs = props.clock.nowMs();
	const abortWake = abortedWake(props.signal);
	let schedule: ApprovalWaitSchedule = {
		startMs,
		nextHeartbeatMs: startMs + heartbeatIntervalMs,
		nextPollMs: startMs + pollIntervalMs,
		heartbeatCount: 0,
		currentPollIntervalMs: pollIntervalMs,
	};
	let outstandingPoll: Promise<ApprovalWaitWake> | null = null;
	let finished = false;

	const elapsedMs = (): number => props.clock.nowMs() - schedule.startMs;

	const startPollWhenDue = (nowMs: number): void => {
		if (outstandingPoll !== null || nowMs < schedule.nextPollMs) {
			return;
		}
		outstandingPoll = Promise.resolve()
			.then(() =>
				props.pollDecision({
					operationId: props.operationId,
					pollCapability: props.pollCapability,
					signal: props.signal,
				}),
			)
			.then(
				(answer): ApprovalWaitWake => ({ kind: 'polled', answer }),
				// A failed poll is retried on the next interval; the deadline still bounds the wait.
				(): ApprovalWaitWake => ({ kind: 'polled', answer: { decision: 'pending' } }),
			);
	};

	const takeHeartbeat = (nowMs: number): ApprovalWaitEvent => {
		const heartbeatCount = schedule.heartbeatCount + 1;
		const scheduled = schedule.nextHeartbeatMs + heartbeatIntervalMs;
		schedule = {
			...schedule,
			heartbeatCount,
			nextHeartbeatMs: scheduled > nowMs ? scheduled : nowMs + heartbeatIntervalMs,
		};
		return { kind: 'heartbeat', sequence: heartbeatCount, elapsedMs: nowMs - schedule.startMs };
	};

	/** Advances until one event is due. Each round either reports or moves the clock forward. */
	const advance = async (): Promise<ApprovalWaitEvent> => {
		if (props.signal.aborted) {
			return { kind: 'aborted' };
		}
		const nowMs = props.clock.nowMs();
		if (nowMs >= props.waitDeadlineMs) {
			return { kind: 'wait_expired', elapsedMs: elapsedMs() };
		}
		startPollWhenDue(nowMs);
		if (nowMs >= schedule.nextHeartbeatMs) {
			return takeHeartbeat(nowMs);
		}
		const wakeAtMs = Math.min(
			schedule.nextHeartbeatMs,
			props.waitDeadlineMs,
			outstandingPoll === null ? schedule.nextPollMs : Number.POSITIVE_INFINITY,
		);
		// Each round's sleep is cancelled once the round settles, so a sleep that lost the race to
		// a poll answer never fires later on a stale schedule.
		const roundSleep = new AbortController();
		const cancelRoundSleep = (): void => {
			roundSleep.abort();
		};
		props.signal.addEventListener('abort', cancelRoundSleep, { once: true });
		const clockWake = props.clock
			.sleepUntil(wakeAtMs, roundSleep.signal)
			.then((sleep): ApprovalWaitWake => ({ kind: 'clock', sleep }));
		const wake = await Promise.race(
			outstandingPoll === null ? [abortWake, clockWake] : [abortWake, outstandingPoll, clockWake],
		);
		props.signal.removeEventListener('abort', cancelRoundSleep);
		cancelRoundSleep();
		// A clock that can no longer sleep (its transport was cancelled with the request) ends the
		// wait: retrying would park a fresh sleep on a dead clock, forever.
		if (
			wake.kind === 'aborted' ||
			(wake.kind === 'clock' && wake.sleep === 'aborted') ||
			props.signal.aborted
		) {
			return { kind: 'aborted' };
		}
		if (wake.kind === 'polled') {
			outstandingPoll = null;
			const answeredAtMs = props.clock.nowMs();
			if (props.signal.aborted) {
				return { kind: 'aborted' };
			}
			if (answeredAtMs >= props.waitDeadlineMs) {
				// A late answer never outlives the wait: report expiry, not the decision.
				return { kind: 'wait_expired', elapsedMs: elapsedMs() };
			}
			if (wake.answer.decision !== 'pending') {
				return { kind: 'decided', decision: wake.answer, elapsedMs: elapsedMs() };
			}
			const currentPollIntervalMs = Math.min(schedule.currentPollIntervalMs * 2, maxPollIntervalMs);
			schedule = {
				...schedule,
				currentPollIntervalMs,
				nextPollMs: answeredAtMs + currentPollIntervalMs,
			};
		}
		return await advance();
	};

	const events: ApprovalWaitEvents = {
		async next(): Promise<IteratorResult<ApprovalWaitEvent, undefined>> {
			if (finished) {
				return { done: true, value: undefined };
			}
			const event = await advance();
			finished = event.kind !== 'heartbeat';
			return { done: false, value: event };
		},
		[Symbol.asyncIterator](): ApprovalWaitEvents {
			return events;
		},
	};
	return events;
}
