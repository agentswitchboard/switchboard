import type { ConfirmActionButtonState } from '@agent-collaboration/switchboard-ui/ui/confirm-action-button';
import { useEffect, useEffectEvent, useState } from 'react';

interface ApprovalConfirmationOptions<Action extends string | number> {
	readonly requestId: string;
	readonly isDecided: boolean;
	readonly decidedAction: Action | undefined;
	readonly collapseDelayMs: number | undefined;
	readonly onCollapseComplete?: (() => void) | undefined;
}

interface ApprovalConfirmation<Action extends string | number> {
	readonly collapsePhase: ApprovalCollapsePhase;
	readonly confirmedAction: Action | undefined;
	readonly selectAction: (action: Action) => void;
	readonly stateFor: (action: Action) => ConfirmActionButtonState;
}

export type ApprovalCollapsePhase = 'steady' | 'confirming' | 'collapsing';

interface ApprovalTransition {
	readonly requestId: string;
	readonly isDecided: boolean;
	readonly delayMs: number;
	readonly phase: ApprovalCollapsePhase;
}

export function useApprovalConfirmation<Action extends string | number>({
	requestId,
	isDecided,
	decidedAction,
	collapseDelayMs = 400,
	onCollapseComplete,
}: ApprovalConfirmationOptions<Action>): ApprovalConfirmation<Action> {
	const [transition, setTransition] = useState<ApprovalTransition>({
		requestId,
		isDecided,
		delayMs: 0,
		phase: 'steady',
	});
	const [selectedAction, setSelectedAction] = useState<Action>();
	// A new callback from the parent must not restart either timer or repeat a settled decision.
	const notifyCollapseComplete = useEffectEvent((): void => onCollapseComplete?.());

	if (transition.requestId !== requestId || transition.isDecided !== isDecided) {
		const sameRequest = transition.requestId === requestId;
		const reduceMotion =
			typeof window !== 'undefined' &&
			(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
		const delayMs =
			sameRequest &&
			isDecided &&
			!reduceMotion &&
			selectedAction !== undefined &&
			selectedAction === decidedAction
				? collapseDelayMs
				: 0;
		setTransition({ requestId, isDecided, delayMs, phase: delayMs > 0 ? 'confirming' : 'steady' });
		if (!sameRequest || !isDecided) setSelectedAction(undefined);
	}

	useEffect(() => {
		if (transition.phase === 'steady') {
			if (transition.isDecided) notifyCollapseComplete();
			return undefined;
		}
		const isConfirming = transition.phase === 'confirming';
		// Keep the grid's content at its existing height through the 300 ms CSS collapse.
		const timeout = window.setTimeout(
			() => {
				setTransition({ ...transition, phase: isConfirming ? 'collapsing' : 'steady' });
			},
			isConfirming ? transition.delayMs : 300,
		);
		return (): void => window.clearTimeout(timeout);
	}, [transition]);

	const confirmedAction =
		transition.phase !== 'steady' && selectedAction === decidedAction ? selectedAction : undefined;
	return {
		collapsePhase: transition.phase,
		confirmedAction,
		selectAction: setSelectedAction,
		stateFor: (action): ConfirmActionButtonState => {
			if (confirmedAction === undefined) return 'idle';
			return confirmedAction === action ? 'confirmed' : 'sibling';
		},
	};
}
