import { cn } from 'cn';
import { AlertTriangleIcon, Trash2Icon } from 'lucide-react';
import { useState, type ReactElement, type ReactNode } from 'react';

import { Button, type ButtonProps } from './button';
import {
	DestructiveConfirmDialog,
	type DestructiveConfirmDialogTarget,
} from './destructive-confirm-dialog';
import { Spinner } from './spinner';
import { DEFAULT_ARM_GUARD_MS, useArmedTrigger, type ArmedTriggerPhase } from './use-armed-trigger';

/**
 * Two-stage confirmation phase for a sensitive action.
 * - `idle`: resting button; the first press starts arming.
 * - `arming`: the button shows its armed state and ignores presses until the delay elapses.
 * - `armed`: the button reads `armedLabel`; a second press opens the dialog. Any outside
 *   pointer press, focus leaving the button, Escape, or `disabled` disarms it.
 * - `pending`: the action is in progress and the trigger is disabled.
 * - `dialog`: the AlertDialog explains the repercussions; only its final action calls `onConfirm`.
 */
export type ConfirmedDestructivePhase = ArmedTriggerPhase | 'dialog' | 'pending';

export interface ConfirmedDestructiveButtonProps {
	/** Accessible name and resting text (hidden visually when icon-only). */
	readonly label: string;
	/** Text shown once armed, for example `Confirm remove`. */
	readonly armedLabel: string;
	/** Resting state renders a compact icon-only control named by `label`. */
	readonly iconOnly?: boolean;
	/** Resting state is icon-only below `sm` and icon + label from `sm` up. */
	readonly phoneIconOnly?: boolean;
	readonly variant?: 'destructive-outline' | 'destructive' | 'secondary' | 'default' | 'warning';
	readonly armedVariant?: 'destructive-solid' | 'destructive' | 'warning-solid';
	readonly size?: ButtonProps['size'];
	readonly icon?: ReactNode;
	readonly armedIcon?: ReactNode;
	/** Delay before a second press can open the dialog. Defaults to 180 ms. */
	readonly armDelayMs?: number;
	readonly dialogSeverity?: 'destructive' | 'warning';
	readonly dialogTarget?: DestructiveConfirmDialogTarget;
	readonly dialogConsequences: readonly [string, ...string[]];
	readonly dialogReversibility: string;
	readonly dialogEscalationWarning?: string;
	readonly dialogBlockedNotice?: string;
	readonly pending?: boolean;
	readonly pendingLabel?: string;
	readonly dialogTitle: string;
	readonly dialogDescription: string;
	readonly dialogDetails?: ReactNode;
	readonly dialogConfirmLabel: string;
	readonly dialogConfirmIcon?: ReactNode;
	readonly disabled?: boolean;
	/** Centres a 44px x 44px phone tap target on the resting button (see `Button` `phoneHitbox`). */
	readonly phoneHitbox?: boolean;
	/**
	 * Lets the label wrap onto more lines inside a narrow container (for example a fixed-width
	 * table action column) instead of overflowing it.
	 */
	readonly wrap?: boolean;
	readonly className?: string;
	readonly onConfirm: () => void;
}

const WRAPPING_BUTTON_CLASS = 'h-auto max-w-full whitespace-normal py-1 text-center';

function resolveRestingSize(
	iconOnly: boolean,
	size: ButtonProps['size'],
): NonNullable<ButtonProps['size']> {
	if (!iconOnly) {
		return size ?? 'sm';
	}
	return size === 'xs' || size === '2xs' || size === 'icon-xs' ? 'icon-xs' : 'icon';
}

export function ConfirmedDestructiveButton(props: ConfirmedDestructiveButtonProps): ReactElement {
	const [dialogOpen, setDialogOpen] = useState(false);
	const pending = props.pending === true;
	const disabled = pending || props.disabled === true;
	const { phase, buttonRefCallback, handleBlur, arm, disarm } = useArmedTrigger({
		armDelayMs: props.armDelayMs ?? DEFAULT_ARM_GUARD_MS,
		unavailable: disabled,
	});
	const showArmed = phase !== 'idle';
	const isArmed = phase === 'armed';

	if (disabled && dialogOpen) setDialogOpen(false);

	const icon = props.icon ?? <Trash2Icon className="size-3.5" aria-hidden="true" />;
	const armedIcon = props.armedIcon ?? (
		<AlertTriangleIcon className="size-3.5" aria-hidden="true" />
	);
	const triggerLabel = pending
		? (props.pendingLabel ?? 'Confirming…')
		: showArmed
			? props.armedLabel
			: props.label;
	const compact = props.iconOnly === true;
	const phoneIconOnly = props.phoneIconOnly === true && !compact;

	return (
		<>
			<Button
				ref={buttonRefCallback}
				type="button"
				data-sb-confirm-phase={pending ? 'pending' : dialogOpen ? 'dialog' : phase}
				variant={
					showArmed ? (props.armedVariant ?? 'destructive-solid') : (props.variant ?? 'destructive')
				}
				size={resolveRestingSize(compact, props.size)}
				disabled={disabled}
				aria-busy={pending ? true : undefined}
				title={compact || phoneIconOnly ? triggerLabel : undefined}
				aria-label={phase === 'arming' ? props.label : compact ? triggerLabel : undefined}
				phoneHitbox={props.phoneHitbox === true}
				className={cn(
					showArmed && 'sb-step-up-enter',
					props.wrap === true && !compact ? WRAPPING_BUTTON_CLASS : undefined,
					props.className,
				)}
				onBlur={handleBlur}
				onClick={(): void => {
					if (disabled || dialogOpen) return;
					if (phase === 'idle') {
						arm();
						return;
					}
					if (!isArmed) return;
					disarm();
					setDialogOpen(true);
				}}
			>
				{pending ? <Spinner aria-hidden="true" /> : showArmed ? armedIcon : icon}
				{compact ? null : (
					<span className={phoneIconOnly ? 'sr-only sm:not-sr-only' : undefined}>
						{triggerLabel}
					</span>
				)}
			</Button>
			<DestructiveConfirmDialog
				open={dialogOpen}
				onOpenChange={setDialogOpen}
				severity={props.dialogSeverity}
				title={props.dialogTitle}
				summary={props.dialogDescription}
				target={props.dialogTarget}
				consequences={props.dialogConsequences}
				reversibility={props.dialogReversibility}
				details={props.dialogDetails}
				escalationWarning={props.dialogEscalationWarning}
				blockedNotice={props.dialogBlockedNotice}
				confirmLabel={props.dialogConfirmLabel}
				confirmIcon={props.dialogConfirmIcon ?? icon}
				disabled={disabled}
				onConfirm={props.onConfirm}
			/>
		</>
	);
}
