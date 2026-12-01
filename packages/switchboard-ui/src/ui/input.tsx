// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

const inputVariants = cva(
	'w-full rounded-md border border-border bg-input px-3 text-foreground transition-colors outline-none placeholder:text-faint-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/25 disabled:cursor-not-allowed disabled:opacity-50',
	{
		variants: {
			/** Named `inputSize` because `size` is a native `<input>` attribute. */
			inputSize: {
				default: 'h-9',
				/** Touch-target height used by ceremony forms on phone viewports. */
				lg: 'h-11',
			},
			typography: {
				default: 'text-sm',
				/** Handles and identifiers. */
				mono: 'font-mono text-sm',
				/** Long read-only secrets such as a TOTP setup key. */
				'mono-sm': 'font-mono text-xs',
				/** One-time codes, spaced for digit-by-digit reading. */
				code: 'font-mono text-sm tracking-widest',
			},
		},
		defaultVariants: {
			inputSize: 'default',
			typography: 'default',
		},
	},
);

export type InputProps = ComponentProps<'input'> & VariantProps<typeof inputVariants>;

export function Input({
	className,
	inputSize = 'default',
	typography = 'default',
	...props
}: InputProps): ReactElement {
	return (
		<input
			data-slot="input"
			className={cn(inputVariants({ inputSize, typography, className }))}
			{...props}
		/>
	);
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>): ReactElement {
	return (
		<textarea
			data-slot="textarea"
			className={cn(
				'min-h-20 w-full rounded-md border border-border bg-input px-3 py-2 text-sm text-foreground transition-colors outline-none placeholder:text-faint-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/25 disabled:cursor-not-allowed disabled:opacity-50',
				className,
			)}
			{...props}
		/>
	);
}
