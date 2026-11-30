// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

export function Table({ className, ...props }: ComponentProps<'table'>): ReactElement {
	return (
		<div className="w-full overflow-x-auto">
			<table
				data-slot="table"
				className={cn('w-full border-collapse text-sm', className)}
				{...props}
			/>
		</div>
	);
}

export function TableHeader({ className, ...props }: ComponentProps<'thead'>): ReactElement {
	return <thead data-slot="table-header" className={cn('bg-muted/60', className)} {...props} />;
}

export function TableBody({ className, ...props }: ComponentProps<'tbody'>): ReactElement {
	return (
		<tbody
			data-slot="table-body"
			className={cn('[&_tr:last-child]:border-0', className)}
			{...props}
		/>
	);
}

export function TableRow({ className, ...props }: ComponentProps<'tr'>): ReactElement {
	return (
		<tr
			data-slot="table-row"
			className={cn(
				'border-b border-border-subtle transition-colors hover:bg-accent/35',
				className,
			)}
			{...props}
		/>
	);
}

export function TableHead({ className, ...props }: ComponentProps<'th'>): ReactElement {
	return (
		<th
			data-slot="table-head"
			className={cn(
				'border-b border-border-subtle px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wider text-faint-foreground',
				className,
			)}
			{...props}
		/>
	);
}

export function TableCell({ className, ...props }: ComponentProps<'td'>): ReactElement {
	return (
		<td
			data-slot="table-cell"
			className={cn('px-4 py-3 align-middle text-foreground', className)}
			{...props}
		/>
	);
}
