// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

export function Card({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="card"
			className={cn(
				'flex min-w-0 flex-col rounded-lg border border-border-subtle bg-card text-card-foreground',
				className,
			)}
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
