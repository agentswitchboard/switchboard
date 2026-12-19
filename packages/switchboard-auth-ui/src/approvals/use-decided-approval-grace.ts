import { useCallback, useEffect, useRef, useState } from 'react';

import type { ApprovalDetailsInteraction } from './approval-card-details';

interface ApprovalStatusSnapshot {
	readonly requestId: string;
	readonly status: string;
}

interface GracePeriod {
	readonly paused: boolean;
	readonly remainingMs: number;
}

interface GraceTimer {
	readonly period: GracePeriod;
	readonly deadline: number;
	readonly timeout: number;
}

interface DecidedApprovalGraceOptions {
	readonly requests: readonly ApprovalStatusSnapshot[];
	readonly viewingWaiting: boolean;
	readonly decidedGraceMs?: number;
}

interface DecidedApprovalGrace {
	readonly clear: () => void;
	readonly isWaiting: (record: ApprovalStatusSnapshot) => boolean;
	readonly detailsFor: (record: ApprovalStatusSnapshot) => ApprovalDetailsInteraction;
}

export function useDecidedApprovalGrace({
	requests,
	viewingWaiting,
	decidedGraceMs = 30_000,
}: DecidedApprovalGraceOptions): DecidedApprovalGrace {
	const [previousRequests, setPreviousRequests] = useState(requests);
	const [savedPeriods, setPeriods] = useState<ReadonlyMap<string, GracePeriod>>(() => new Map());
	// The reader chooses its implicit card during this render. Expose newly started
	// periods before that choice, even on the render that schedules reconciliation.
	let periods = savedPeriods;
	const timers = useRef(new Map<string, GraceTimer>());

	// Reconcile before committing so a settling card keeps its mounted details grid in Waiting.
	if (requests !== previousRequests) setPreviousRequests(requests);
	if (!viewingWaiting && periods.size > 0) {
		periods = new Map();
		setPeriods(periods);
	} else if (viewingWaiting && requests !== previousRequests) {
		const previouslyWaiting = new Set(
			previousRequests
				.filter((record) => record.status === 'waiting')
				.map((record) => record.requestId),
		);
		const nextPeriods = new Map<string, GracePeriod>();
		for (const record of requests) {
			if (record.status === 'waiting') continue;
			const existingPeriod = periods.get(record.requestId);
			if (existingPeriod !== undefined) {
				nextPeriods.set(record.requestId, existingPeriod);
			} else if (decidedGraceMs > 0 && previouslyWaiting.has(record.requestId)) {
				nextPeriods.set(record.requestId, { paused: false, remainingMs: decidedGraceMs });
			}
		}
		if (periods.size > 0 || nextPeriods.size > 0) {
			periods = nextPeriods;
			setPeriods(periods);
		}
	}

	useEffect(() => {
		const activeTimers = timers.current;
		return (): void => {
			for (const timer of activeTimers.values()) window.clearTimeout(timer.timeout);
			activeTimers.clear();
		};
	}, []);

	useEffect(() => {
		const activeTimers = timers.current;
		for (const [requestId, timer] of activeTimers) {
			if (periods.get(requestId) !== timer.period) {
				window.clearTimeout(timer.timeout);
				activeTimers.delete(requestId);
			}
		}
		for (const [requestId, period] of periods) {
			if (period.paused || activeTimers.has(requestId)) continue;
			const deadline = performance.now() + period.remainingMs;
			const timeout = window.setTimeout(() => {
				setPeriods((current) => {
					if (current.get(requestId) !== period) return current;
					const updated = new Map(current);
					updated.delete(requestId);
					return updated;
				});
			}, period.remainingMs);
			activeTimers.set(requestId, { period, deadline, timeout });
		}
	}, [periods]);

	const setDetailsExpanded = useCallback((requestId: string, expanded: boolean): void => {
		const timer = timers.current.get(requestId);
		const now = performance.now();
		setPeriods((current) => {
			const period = current.get(requestId);
			if (period === undefined || period.paused === expanded) return current;
			const remainingMs =
				expanded && timer?.period === period
					? Math.max(0, Math.ceil(timer.deadline - now))
					: period.remainingMs;
			return new Map(current).set(requestId, { paused: expanded, remainingMs });
		});
	}, []);

	const clear = useCallback((): void => setPeriods(new Map()), []);
	return {
		clear,
		isWaiting: (record): boolean => record.status === 'waiting' || periods.has(record.requestId),
		detailsFor: (record): ApprovalDetailsInteraction => {
			const period = periods.get(record.requestId);
			return period === undefined
				? {}
				: {
						detailsExpanded: period.paused,
						onDetailsExpandedChange: setDetailsExpanded,
					};
		},
	};
}
