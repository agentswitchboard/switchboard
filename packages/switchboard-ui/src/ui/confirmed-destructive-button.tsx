import { cn } from 'cn';
import { AlertTriangleIcon, Trash2Icon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from './alert-dialog';
import { Button, type ButtonProps } from './button';
import { Spinner } from './spinner';

/**
 * Two-stage confirmation phase for a sensitive action.
 * - `idle`: resting button; the first press starts arming.
 * - `arming`: the button shows a spinner and ignores presses until the delay elapses.
 * - `armed`: the button reads `armedLabel`; a second press opens the dialog. Any outside
 *   pointer press, focus leaving the button, Escape, or `disabled` disarms it.
 * - `dialog`: the AlertDialog explains the repercussions; only its final action calls `onConfirm`.
 */
export type ConfirmedDestructivePhase = 'idle' | 'arming' | 'armed' | 'dialog';

export interface ConfirmedDestructiveButtonProps {
	/** Accessible name and resting text (hidden visually when icon-only). */
	readonly label: string;
	/** Text shown once armed, for example `Confirm remove`. */
	readonly armedLabel: string;
	/** Resting state renders a compact icon-only control named by `label`. */
	readonly iconOnly?: boolean;
	/** Resting state is icon-only below `sm` and icon + label from `sm` up. */
	readonly phoneIconOnly?: boolean;
	readonly variant?: 'destructive' | 'secondary';
	readonly armedVariant?: 'destructive-solid' | 'destructive';
	readonly size?: ButtonProps['size'];
	readonly icon?: ReactNode;
	readonly armedIcon?: ReactNode;
	/** Delay before a second press can open the dialog. Defaults to 500 ms. */
	readonly armDelayMs?: number;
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
	const [phase, setPhase] = useState<ConfirmedDestructivePhase>('idle');
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	// True once the open dialog's confirm has fired; reset each time the dialog is (re)opened.
	const confirmConsumedRef = useRef(true);
	const disabled = props.disabled === true;
	const armDelayMs = props.armDelayMs ?? 500;
	const isArming = phase === 'arming';
	const isArmed = phase === 'armed';
	const canDisarm = isArming || isArmed;

	// Disarm, and close an open dialog, synchronously when the action becomes unavailable
	// (render-time state adjustment). The dialog stays closed when the action is re-enabled.
	if (disabled && phase !== 'idle') {
		setPhase('idle');
	}

	useEffect((): (() => void) | undefined => {
		if (!canDisarm) {
			return undefined;
		}
		const handlePointerDown = (event: PointerEvent): void => {
			const target = event.target;
			if (target instanceof Node && buttonRef.current?.contains(target) === true) {
				return;
			}
			setPhase('idle');
		};
		const handleKeyDown = (event: KeyboardEvent): void => {
			if (event.key === 'Escape') {
				// Capture phase + stopPropagation: Escape only disarms this button and does not
				// also dismiss an engaged surface (for example the Request Bar backdrop) behind it.
				event.stopPropagation();
				setPhase('idle');
			}
		};
		document.addEventListener('pointerdown', handlePointerDown, true);
		document.addEventListener('keydown', handleKeyDown, true);
		return (): void => {
			document.removeEventListener('pointerdown', handlePointerDown, true);
			document.removeEventListener('keydown', handleKeyDown, true);
		};
	}, [canDisarm]);

	useEffect((): (() => void) | undefined => {
		if (!isArming) return undefined;
		const armTimer = window.setTimeout((): void => {
			setPhase((currentPhase) => (currentPhase === 'arming' ? 'armed' : currentPhase));
		}, armDelayMs);
		return (): void => {
			window.clearTimeout(armTimer);
		};
	}, [armDelayMs, isArming]);

	const icon = props.icon ?? <Trash2Icon className="size-3.5" aria-hidden="true" />;
	const armedIcon = props.armedIcon ?? (
		<AlertTriangleIcon className="size-3.5" aria-hidden="true" />
	);
	const iconOnlyResting = props.iconOnly === true && !isArmed;
	const phoneIconOnlyResting = props.phoneIconOnly === true && !isArmed && !iconOnlyResting;

	return (
		<>
			<Button
				ref={buttonRef}
				type="button"
				data-sb-confirm-phase={phase}
				variant={
					isArmed ? (props.armedVariant ?? 'destructive-solid') : (props.variant ?? 'destructive')
				}
				size={resolveRestingSize(iconOnlyResting, props.size)}
				disabled={disabled}
				aria-busy={isArming ? true : undefined}
				aria-label={iconOnlyResting ? props.label : undefined}
				phoneHitbox={props.phoneHitbox === true}
				className={cn(props.wrap === true ? WRAPPING_BUTTON_CLASS : undefined, props.className)}
				onBlur={(event): void => {
					const nextFocus = event.relatedTarget;
					if (
						canDisarm &&
						!(nextFocus instanceof Node && buttonRef.current?.contains(nextFocus) === true)
					) {
						setPhase('idle');
					}
				}}
				onClick={(): void => {
					if (disabled) return;
					if (phase === 'idle') {
						setPhase(armDelayMs === 0 ? 'armed' : 'arming');
						return;
					}
					if (!isArmed) return;
					confirmConsumedRef.current = false;
					setPhase('dialog');
				}}
			>
				{isArming ? <Spinner aria-hidden="true" /> : isArmed ? armedIcon : icon}
				{iconOnlyResting ? null : (
					<span className={phoneIconOnlyResting ? 'sr-only sm:not-sr-only' : undefined}>
						{isArmed ? props.armedLabel : props.label}
					</span>
				)}
			</Button>
			<AlertDialog
				open={phase === 'dialog'}
				onOpenChange={(open): void => {
					if (!open) {
						setPhase('idle');
					}
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{props.dialogTitle}</AlertDialogTitle>
						<AlertDialogDescription>{props.dialogDescription}</AlertDialogDescription>
					</AlertDialogHeader>
					{props.dialogDetails === undefined ? null : (
						<div data-slot="confirm-details" className="flex flex-col gap-3">
							{props.dialogDetails}
						</div>
					)}
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							disabled={disabled || phase !== 'dialog'}
							onClick={(): void => {
								// The action became unavailable while the dialog was still mounted (for example
								// during its exit transition): never confirm.
								if (disabled) return;
								// Synchronous guard: a second press before re-render, or during the dialog's
								// exit transition, never confirms twice.
								if (confirmConsumedRef.current) return;
								confirmConsumedRef.current = true;
								setPhase('idle');
								props.onConfirm();
							}}
						>
							{props.dialogConfirmIcon ?? icon}
							<span>{props.dialogConfirmLabel}</span>
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
