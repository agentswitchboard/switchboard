import { AlertTriangleIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import type { ButtonProps } from './button';
import { ConfirmActionButton, type ConfirmActionButtonState } from './confirm-action-button';
import { Spinner } from './spinner';
import { useArmedTrigger, type ArmedTriggerPhase } from './use-armed-trigger';

/**
 * Two-stage phase of an action that needs a deliberate second press, as
 * `ConfirmedDestructiveButton` arms:
 * - `idle`: resting button; the first press starts arming.
 * - `arming`: a spinner, ignoring presses, until the arm delay elapses (no accidental double tap).
 * - `armed`: the same button reads `armedLabel`; a second press calls `onConfirm`. Any outside
 *   pointer press, focus leaving the button, Escape, or the button becoming unavailable disarms it.
 */
export type ArmedActionPhase = ArmedTriggerPhase;

export interface ArmedActionButtonProps {
	readonly 'data-sb-action-id'?: string;
	readonly 'data-sb-prepared-action'?: 'true' | 'false';
	/** Accessible name and resting text. */
	readonly label: string;
	/** Text once armed, for example `Confirm with passkey`. */
	readonly armedLabel: string;
	/** Text while `pending`; defaults to `Confirming…`. */
	readonly pendingLabel?: string;
	/** Text once `confirmState` is `confirmed`. */
	readonly confirmedLabel: string;
	readonly variant?: ButtonProps['variant'];
	/** Variant once armed; defaults to `variant`. */
	readonly armedVariant?: ButtonProps['variant'];
	/** The confirmed look: `positive` (check), `neutral` (cross, secondary) or `destructive` (cross, red). */
	readonly tone?: 'positive' | 'neutral' | 'destructive';
	readonly size?: ButtonProps['size'];
	readonly icon?: ReactNode;
	readonly armedIcon?: ReactNode;
	/** Delay before a second press can confirm. Defaults to 500 ms; `0` arms at once. */
	readonly armDelayMs?: number;
	/** True while the confirmed action (for example a passkey prompt) runs. */
	readonly pending?: boolean;
	/** Settle state, as `useApprovalConfirmation` reports it for this action. */
	readonly confirmState?: ConfirmActionButtonState;
	readonly disabled?: boolean;
	readonly className?: string;
	/** Told the phase on mount and whenever it changes. */
	readonly onPhaseChange?: (phase: ArmedActionPhase) => void;
	/**
	 * The second press once armed, called synchronously inside that click so it stays a fresh user
	 * gesture (WebAuthn requires one).
	 */
	readonly onConfirm: () => void;
}

const DEFAULT_ARM_DELAY_MS = 500;

/**
 * A button that arms in place before it acts: press once to arm (a short spinner, then the armed
 * label), press again to confirm. It then shows `pending`, and settles as `ConfirmActionButton`
 * does (`confirmed` pop, `sibling` fade).
 */
export function ArmedActionButton(props: ArmedActionButtonProps): ReactElement {
	const disabled = props.disabled === true;
	const pending = props.pending === true;
	const confirmState = props.confirmState ?? 'idle';
	const unavailable = disabled || pending || confirmState !== 'idle';
	const { phase, buttonRefCallback, handleBlur, arm, disarm } = useArmedTrigger({
		armDelayMs: props.armDelayMs ?? DEFAULT_ARM_DELAY_MS,
		unavailable,
		onPhaseChange: props.onPhaseChange,
	});
	const isArming = phase === 'arming';
	const isArmed = phase === 'armed';

	const variant = props.variant ?? 'default';
	return (
		<ConfirmActionButton
			ref={buttonRefCallback}
			type="button"
			state={confirmState}
			tone={props.tone ?? 'positive'}
			confirmedLabel={props.confirmedLabel}
			variant={isArmed ? (props.armedVariant ?? variant) : variant}
			size={props.size ?? 'sm'}
			disabled={disabled || pending}
			aria-busy={isArming || pending ? true : undefined}
			data-sb-action-id={props['data-sb-action-id']}
			data-sb-prepared-action={props['data-sb-prepared-action']}
			data-sb-confirm-phase={pending ? 'pending' : phase}
			{...(props.className === undefined ? {} : { className: props.className })}
			onBlur={handleBlur}
			onClick={(): void => {
				if (unavailable) return;
				if (phase === 'idle') {
					arm();
					return;
				}
				if (!isArmed) return;
				disarm();
				props.onConfirm();
			}}
		>
			{pending ? (
				<>
					<Spinner aria-hidden="true" />
					<span>{props.pendingLabel ?? 'Confirming…'}</span>
				</>
			) : isArming ? (
				<>
					<Spinner aria-hidden="true" />
					<span>{props.label}</span>
				</>
			) : isArmed ? (
				<span key="armed" className="sb-step-up-enter inline-flex items-center gap-2">
					{props.armedIcon ??
						(props.tone === 'destructive' ? (
							<AlertTriangleIcon className="size-3.5" aria-hidden="true" />
						) : null)}
					<span>{props.armedLabel}</span>
				</span>
			) : (
				<>
					{props.icon}
					<span>{props.label}</span>
				</>
			)}
		</ConfirmActionButton>
	);
}
