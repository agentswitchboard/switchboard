// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

export function Input({ className, ...props }: ComponentProps<'input'>): ReactElement {
	return (
		<input
			data-slot="input"
			className={cn(
				'h-9 w-full rounded-md border border-border bg-input px-3 text-sm text-foreground transition-colors outline-none placeholder:text-faint-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/25 disabled:cursor-not-allowed disabled:opacity-50',
				className,
			)}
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
