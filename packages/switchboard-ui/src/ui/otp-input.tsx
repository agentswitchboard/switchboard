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

function normalizeDigits(raw: string, maxLength: number): string {
	return raw.replace(/\D/gu, '').slice(0, maxLength);
}

/**
 * Pure Base UI / Tailwind 6-slot numeric OTP input.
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

	return (
		<div
			data-slot="otp-input"
			className={cn('relative inline-flex w-full items-center', className)}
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
				maxLength={length}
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
			<div aria-hidden="true" className="grid w-full grid-cols-6 gap-2">
				{Array.from({ length }, (_, slotIndex) => {
					const digit = digits[slotIndex] ?? '';
					const isActive = focused && !disabled && activeSlot === slotIndex;
					return (
						<div
							key={slotIndex}
							data-slot="otp-slot"
							data-active={isActive ? 'true' : undefined}
							className={cn(
								'flex h-11 items-center justify-center rounded-md border bg-input font-mono text-base font-semibold text-foreground tabular-nums transition-colors',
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
				})}
			</div>
		</div>
	);
}
