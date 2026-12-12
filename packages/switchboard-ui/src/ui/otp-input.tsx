import { cn } from 'cn';
import {
	useRef,
	useState,
	type ClipboardEvent,
	type KeyboardEvent,
	type ReactElement,
} from 'react';

export interface OtpInputProps {
	readonly id?: string;
	readonly name?: string;
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly onComplete?: (value: string) => void;
	readonly length?: number;
	readonly disabled?: boolean;
	readonly autoFocus?: boolean;
	readonly ariaLabel?: string;
	readonly ariaInvalid?: boolean;
	readonly ariaDescribedBy?: string;
	readonly className?: string;
}

const DEFAULT_OTP_LENGTH = 6;
/** A 6-digit code reads as two groups of three (`123 — 456`); other lengths stay one row. */
const SPLIT_OTP_LENGTH = 6;

function normalizeDigits(raw: string, maxLength: number): string {
	return raw.replace(/\D/gu, '').slice(0, maxLength);
}

/**
 * Pure Base UI / Tailwind numeric OTP input with compact fixed-size slots (never stretched to
 * its container's width); a 6-digit code splits `3 — 3`.
 * Zero runtime style injection (strict `style-src 'self'` CSP safe).
 */
export function OtpInput({
	id,
	name,
	value,
	onChange,
	onComplete,
	length = DEFAULT_OTP_LENGTH,
	disabled = false,
	autoFocus = false,
	ariaLabel,
	ariaInvalid,
	ariaDescribedBy,
	className,
}: OtpInputProps): ReactElement {
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [focused, setFocused] = useState(false);
	const digits = normalizeDigits(value, length);
	const activeSlot = Math.min(digits.length, length - 1);

	const updateValue = (raw: string): void => {
		const next = normalizeDigits(raw, length);
		onChange(next);
		if (next.length === length) {
			onComplete?.(next);
		}
	};

	const handlePaste = (event: ClipboardEvent<HTMLInputElement>): void => {
		const pasted = event.clipboardData.getData('text');
		if (pasted.length === 0) return;
		event.preventDefault();
		updateValue(pasted);
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
		if (event.key === 'Backspace' && digits.length > 0) {
			return;
		}
		if (
			event.key.length === 1 &&
			!event.ctrlKey &&
			!event.metaKey &&
			!event.altKey &&
			!/^\d$/u.test(event.key)
		) {
			event.preventDefault();
		}
	};

	const renderSlot = (slotIndex: number): ReactElement => {
		const digit = digits[slotIndex] ?? '';
		const isActive = focused && !disabled && activeSlot === slotIndex;
		return (
			<div
				key={slotIndex}
				data-slot="otp-slot"
				data-active={isActive ? 'true' : undefined}
				className={cn(
					'flex h-12 w-11 shrink-0 items-center justify-center rounded-lg border bg-input font-mono text-lg font-semibold text-foreground tabular-nums transition-colors',
					isActive
						? 'border-primary ring-2 ring-primary/25'
						: ariaInvalid === true
							? 'border-destructive-border'
							: 'border-border',
					disabled ? 'opacity-50' : '',
				)}
			>
				{digit}
			</div>
		);
	};
	const slotIndexes = Array.from({ length }, (_, slotIndex) => slotIndex);
	const splitAt = length === SPLIT_OTP_LENGTH ? SPLIT_OTP_LENGTH / 2 : null;

	return (
		<div
			data-slot="otp-input"
			className={cn('relative inline-flex w-fit items-center justify-center', className)}
			onClick={(): void => {
				if (!disabled) {
					inputRef.current?.focus();
				}
			}}
		>
			<input
				ref={inputRef}
				id={id}
				name={name}
				type="text"
				inputMode="numeric"
				pattern="[0-9]*"
				autoComplete="one-time-code"
				// Password-manager extensions otherwise stamp their icon over the last slot.
				data-1p-ignore="true"
				data-lpignore="true"
				// No native `maxLength`: it would cut formatted text ("123 456") before `updateValue`
				// strips the separators; `normalizeDigits` alone keeps the first `length` digits.
				value={digits}
				disabled={disabled}
				autoFocus={autoFocus}
				aria-label={ariaLabel}
				aria-invalid={ariaInvalid}
				aria-describedby={ariaDescribedBy}
				onFocus={(): void => {
					setFocused(true);
				}}
				onBlur={(): void => {
					setFocused(false);
				}}
				onChange={(event): void => {
					updateValue(event.target.value);
				}}
				onPaste={handlePaste}
				onKeyDown={handleKeyDown}
				className="absolute inset-0 z-10 h-full w-full cursor-text opacity-0 disabled:cursor-not-allowed"
			/>
			{splitAt === null ? (
				<div aria-hidden="true" className="flex items-center gap-1.5">
					{slotIndexes.map(renderSlot)}
				</div>
			) : (
				<div aria-hidden="true" className="flex items-center gap-3">
					<div data-slot="otp-group" className="flex items-center gap-1.5">
						{slotIndexes.slice(0, splitAt).map(renderSlot)}
					</div>
					<span data-slot="otp-separator" className="h-px w-2 bg-border-strong" />
					<div data-slot="otp-group" className="flex items-center gap-1.5">
						{slotIndexes.slice(splitAt).map(renderSlot)}
					</div>
				</div>
			)}
		</div>
	);
}
