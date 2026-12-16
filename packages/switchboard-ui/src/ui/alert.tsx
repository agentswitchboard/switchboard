// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

const alertVariants = cva('flex items-start gap-2.5 rounded-md border px-3.5 py-3 text-sm', {
	variants: {
		variant: {
			positive: 'border-positive-border bg-positive-tint text-foreground',
			info: 'border-primary-border bg-primary-tint text-foreground',
			warning: 'border-warning-border bg-warning-tint text-foreground',
			destructive: 'border-destructive-border bg-destructive-tint text-foreground',
		},
	},
	defaultVariants: {
		variant: 'info',
	},
});

export type AlertProps = ComponentProps<'div'> & VariantProps<typeof alertVariants>;

export function Alert({ className, variant = 'info', ...props }: AlertProps): ReactElement {
	return (
		<div
			role="alert"
			data-slot="alert"
			className={cn(alertVariants({ variant, className }))}
			{...props}
		/>
	);
}

export function AlertTitle({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="alert-title"
			className={cn('font-semibold leading-snug text-foreground', className)}
			{...props}
		/>
	);
}

export function AlertDescription({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="alert-description"
			className={cn('mt-0.5 text-xs text-muted-foreground', className)}
			{...props}
		/>
	);
}
