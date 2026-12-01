// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cva, type VariantProps } from 'class-variance-authority';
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

const tableCellVariants = cva('px-4 py-3 align-middle', {
	variants: {
		tone: {
			default: 'text-foreground',
			muted: 'text-muted-foreground',
			faint: 'text-faint-foreground',
		},
		weight: {
			normal: '',
			medium: 'font-medium',
			semibold: 'font-semibold',
		},
		/** Small tabular monospace for identifiers in audit and list rows. */
		mono: {
			true: 'font-mono text-xs tabular-nums',
			false: '',
		},
	},
	defaultVariants: {
		tone: 'default',
		weight: 'normal',
		mono: false,
	},
});

export type TableCellProps = ComponentProps<'td'> & VariantProps<typeof tableCellVariants>;

export function TableCell({
	className,
	tone = 'default',
	weight = 'normal',
	mono = false,
	...props
}: TableCellProps): ReactElement {
	return (
		<td
			data-slot="table-cell"
			className={cn(tableCellVariants({ tone, weight, mono, className }))}
			{...props}
		/>
	);
}
