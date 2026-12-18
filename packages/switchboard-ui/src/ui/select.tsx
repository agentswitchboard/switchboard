import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

const selectVariants = cva(
	'w-full min-w-0 max-w-full rounded-md border border-border px-2 text-sm text-foreground outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/25 disabled:cursor-not-allowed disabled:opacity-50',
	{
		variants: {
			selectSize: { default: 'h-phone-input sm:h-9', sm: 'h-phone-control sm:h-8 sm:text-xs' },
			surface: { default: 'bg-input', elevated: 'bg-elevated' },
		},
		defaultVariants: { selectSize: 'default', surface: 'default' },
	},
);

export type SelectProps = ComponentProps<'select'> & VariantProps<typeof selectVariants>;

export function Select({ selectSize, surface, className, ...props }: SelectProps): ReactElement {
	return (
		<select
			data-slot="select"
			className={cn(selectVariants({ selectSize, surface, className }))}
			{...props}
		/>
	);
}
