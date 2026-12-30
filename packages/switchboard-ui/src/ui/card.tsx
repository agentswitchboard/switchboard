// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

const cardVariants = cva(
	'flex min-w-0 flex-col rounded-lg border text-card-foreground transition-colors',
	{
		variants: {
			/** Border and surface treatment. `selected` marks the chosen card in a set. */
			emphasis: {
				subtle: 'border-border-subtle bg-card',
				strong: 'border-border bg-card',
				selected: 'border-primary/60 bg-elevated',
			},
			/**
			 * Inner padding. `flush` lets edge-to-edge content (tables) reach the border while the
			 * rounded corners still clip it.
			 */
			padding: {
				none: '',
				flush: 'overflow-hidden',
				md: 'p-4 sm:p-5',
				lg: 'px-4 py-6 sm:p-9',
			},
			elevation: {
				none: '',
				overlay: 'shadow-2xl',
			},
		},
		defaultVariants: {
			emphasis: 'subtle',
			padding: 'none',
			elevation: 'none',
		},
	},
);

export type CardProps = ComponentProps<'div'> & VariantProps<typeof cardVariants>;

export function Card({
	className,
	emphasis = 'subtle',
	padding = 'none',
	elevation = 'none',
	...props
}: CardProps): ReactElement {
	return (
		<div
			data-slot="card"
			className={cn(cardVariants({ emphasis, padding, elevation, className }))}
			{...props}
		/>
	);
}

export function CardHeader({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="card-header"
			className={cn('flex flex-col gap-1.5 p-5', className)}
			{...props}
		/>
	);
}

export function CardTitle({ className, ...props }: ComponentProps<'h3'>): ReactElement {
	return (
		<h3
			data-slot="card-title"
			className={cn('text-base font-semibold tracking-tight text-foreground', className)}
			{...props}
		/>
	);
}

export function CardDescription({ className, ...props }: ComponentProps<'p'>): ReactElement {
	return (
		<p
			data-slot="card-description"
			className={cn('text-sm text-muted-foreground', className)}
			{...props}
		/>
	);
}

export function CardContent({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return <div data-slot="card-content" className={cn('p-5 pt-0', className)} {...props} />;
}

export function CardFooter({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="card-footer"
			className={cn('flex flex-wrap items-center gap-2 p-5 pt-0', className)}
			{...props}
		/>
	);
}
