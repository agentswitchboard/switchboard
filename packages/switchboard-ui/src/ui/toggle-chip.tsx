import { cn } from 'cn';
import type { ComponentProps, MouseEvent, ReactElement, ReactNode } from 'react';

import { Spinner } from './spinner';

export interface ToggleChipProps extends Omit<
	ComponentProps<'button'>,
	'type' | 'aria-pressed' | 'aria-label' | 'children'
> {
	readonly label: string;
	readonly checked: boolean;
	readonly pending?: boolean;
	readonly mono?: boolean;
	readonly icon?: ReactNode;
	readonly phoneHitbox?: boolean;
	readonly onToggle: () => void;
}

export function ToggleChip({
	label,
	checked,
	pending = false,
	disabled = false,
	mono = false,
	icon,
	phoneHitbox = false,
	className,
	onToggle,
	onClick,
	...triggerProps
}: ToggleChipProps): ReactElement {
	return (
		<button
			{...triggerProps}
			type="button"
			data-slot="toggle-chip"
			data-checked={checked ? 'true' : 'false'}
			aria-label={label}
			aria-pressed={checked}
			aria-busy={pending ? true : undefined}
			disabled={disabled || pending}
			onClick={(event: MouseEvent<HTMLButtonElement>): void => {
				onClick?.(event);
				if (!event.defaultPrevented) onToggle();
			}}
			className={cn(
				'inline-flex h-7 max-w-full min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium whitespace-nowrap transition duration-100 active:scale-98 motion-reduce:active:scale-100 disabled:active:scale-100 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45',
				phoneHitbox && 'sb-phone-hitbox',
				checked
					? 'border-primary-border bg-primary-tint text-primary-text hover:bg-primary/20 active:bg-primary/30'
					: 'border-border bg-elevated/60 text-muted-foreground hover:bg-accent active:bg-control-active hover:text-foreground',
				className,
			)}
		>
			{icon}
			<span className={cn('min-w-0 truncate', mono && 'font-mono')}>{label}</span>
			{pending ? (
				<Spinner className="size-3 shrink-0" />
			) : (
				<span
					data-slot="toggle-chip-track"
					aria-hidden="true"
					className={cn(
						'inline-flex h-3.5 w-6 shrink-0 items-center rounded-full p-0.5 transition-colors',
						checked ? 'justify-end bg-primary' : 'justify-start bg-border-strong',
					)}
				>
					<span
						className={cn(
							'size-2.5 rounded-full transition-colors',
							checked ? 'bg-primary-solid-foreground' : 'bg-muted-foreground',
						)}
					/>
				</span>
			)}
		</button>
	);
}
