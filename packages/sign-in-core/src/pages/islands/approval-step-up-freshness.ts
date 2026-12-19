import type { SessionActionStepUpMode } from '@agent-collaboration/switchboard-auth-ui/approvals';
import { useState } from 'react';

import {
	approvalDeadlineTickIntervalMs,
	approvalSecondFactorWindowSeconds,
	approvalStepUpUiSafetyMarginMs,
} from '#sign-in-core/second-factors/second-factor-step-up';

export function computeApprovalStepUpValidUntil(props: {
	readonly anchorMs: number;
	readonly remainingMs: number | undefined;
}): number | null {
	return props.remainingMs === undefined || props.remainingMs <= approvalStepUpUiSafetyMarginMs
		? null
		: props.anchorMs + props.remainingMs - approvalStepUpUiSafetyMarginMs;
}

export function isApprovalStepUpFresh(props: {
	readonly validUntilMs: number | null;
	readonly deadlineTickMs: number;
}): boolean {
	return (
		props.validUntilMs !== null &&
		props.deadlineTickMs + approvalDeadlineTickIntervalMs < props.validUntilMs
	);
}

export function resolveSessionActionStepUpMode(props: {
	readonly hasPasskeyConfirmation: boolean;
	readonly fresh: boolean;
}): SessionActionStepUpMode {
	return !props.hasPasskeyConfirmation
		? 'immediate'
		: props.fresh
			? 'armed-confirm'
			: 'armed-passkey';
}

export function documentBootstrapAnchorMs(now: () => number): number {
	return typeof performance !== 'undefined' &&
		Number.isFinite(performance.timeOrigin) &&
		performance.timeOrigin > 0
		? Math.floor(performance.timeOrigin)
		: now();
}

export function useApprovalStepUpFreshness(props: {
	readonly scopeKey: string;
	readonly initialRemainingMs: number | undefined;
	readonly initialAnchorMs: number;
	readonly deadlineTickMs: number;
	readonly stepUpLapsedGeneration: number;
	readonly hasPasskeyConfirmation: boolean;
	readonly now: () => number;
}): {
	readonly stepUpMode: SessionActionStepUpMode;
	readonly markStepUpLapsed: () => void;
	readonly markStepUpRenewed: () => void;
} {
	const [source, setSource] = useState({
		scopeKey: props.scopeKey,
		remainingMs: props.initialRemainingMs,
		anchorMs: props.initialAnchorMs,
		lapsedGeneration: props.stepUpLapsedGeneration,
	});
	const [validUntilMs, setValidUntilMs] = useState(() =>
		computeApprovalStepUpValidUntil({
			anchorMs: props.initialAnchorMs,
			remainingMs: props.initialRemainingMs,
		}),
	);
	const sourceChanged =
		source.scopeKey !== props.scopeKey ||
		source.remainingMs !== props.initialRemainingMs ||
		source.anchorMs !== props.initialAnchorMs;
	if (sourceChanged || source.lapsedGeneration !== props.stepUpLapsedGeneration) {
		setSource({
			scopeKey: props.scopeKey,
			remainingMs: props.initialRemainingMs,
			anchorMs: props.initialAnchorMs,
			lapsedGeneration: props.stepUpLapsedGeneration,
		});
		setValidUntilMs(
			props.stepUpLapsedGeneration > source.lapsedGeneration
				? null
				: sourceChanged
					? computeApprovalStepUpValidUntil({
							anchorMs: props.initialAnchorMs,
							remainingMs: props.initialRemainingMs,
						})
					: null,
		);
	}
	return {
		stepUpMode: resolveSessionActionStepUpMode({
			hasPasskeyConfirmation: props.hasPasskeyConfirmation,
			fresh: isApprovalStepUpFresh({ validUntilMs, deadlineTickMs: props.deadlineTickMs }),
		}),
		markStepUpLapsed: (): void => setValidUntilMs(null),
		markStepUpRenewed: (): void =>
			setValidUntilMs(
				props.now() + approvalSecondFactorWindowSeconds * 1000 - approvalStepUpUiSafetyMarginMs,
			),
	};
}
