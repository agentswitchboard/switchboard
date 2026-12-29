// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

const tableVariants = cva('w-full border-collapse text-sm', {
	variants: {
		/** `fixed` sizes columns from their header widths instead of their content. */
		layout: {
			auto: '',
			fixed: 'table-fixed',
		},
	},
	defaultVariants: {
		layout: 'auto',
	},
});

export type TableProps = ComponentProps<'table'> & VariantProps<typeof tableVariants>;

export function Table({ className, layout = 'auto', ...props }: TableProps): ReactElement {
	return (
		<div className="w-full overflow-x-auto">
			<table data-slot="table" className={cn(tableVariants({ layout, className }))} {...props} />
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

/** `highlighted` marks the one row a person was brought to. */
export function TableRow({
	className,
	highlighted = false,
	...props
}: ComponentProps<'tr'> & { readonly highlighted?: boolean }): ReactElement {
	return (
		<tr
			data-slot="table-row"
			data-highlighted={highlighted ? 'true' : undefined}
			aria-current={highlighted ? 'true' : undefined}
			className={cn(
				'border-b border-border-subtle transition-colors hover:bg-accent/35',
				highlighted && 'bg-primary-tint',
				className,
			)}
			{...props}
		/>
	);
}

const tableHeadVariants = cva(
	'border-b border-border-subtle py-2.5 text-left text-xs font-semibold uppercase tracking-wider text-faint-foreground',
	{
		variants: {
			/** Horizontal padding; `compact` fits three columns on a 390px phone sheet. */
			density: {
				default: 'px-4',
				compact: 'px-2.5 sm:px-3',
			},
		},
		defaultVariants: {
			density: 'default',
		},
	},
);

export type TableHeadProps = ComponentProps<'th'> & VariantProps<typeof tableHeadVariants>;

export function TableHead({
	className,
	density = 'default',
	...props
}: TableHeadProps): ReactElement {
	return (
		<th
			data-slot="table-head"
			className={cn(tableHeadVariants({ density, className }))}
			{...props}
		/>
	);
}

const tableCellVariants = cva('py-3 align-middle', {
	variants: {
		/** Horizontal padding; matches `TableHead` `density` so columns stay aligned. */
		density: {
			default: 'px-4',
			compact: 'px-2.5 sm:px-3',
		},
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
		density: 'default',
		tone: 'default',
		weight: 'normal',
		mono: false,
	},
});

export type TableCellProps = ComponentProps<'td'> & VariantProps<typeof tableCellVariants>;

export function TableCell({
	className,
	density = 'default',
	tone = 'default',
	weight = 'normal',
	mono = false,
	...props
}: TableCellProps): ReactElement {
	return (
		<td
			data-slot="table-cell"
			className={cn(tableCellVariants({ density, tone, weight, mono, className }))}
			{...props}
		/>
	);
}
