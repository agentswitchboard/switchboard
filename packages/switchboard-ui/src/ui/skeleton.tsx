// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

const skeletonVariants = cva('animate-pulse motion-reduce:animate-none rounded-md bg-accent/60', {
	variants: {
		size: {
			default: 'h-4 w-full',
			sm: 'h-3.5 w-24',
			md: 'h-4 w-48',
			lg: 'h-5 w-64',
			row: 'h-10 w-full',
			block: 'h-16 w-full',
			badge: 'h-7 w-24',
			icon: 'size-4 rounded-sm',
		},
	},
	defaultVariants: {
		size: 'default',
	},
});

export type SkeletonProps = ComponentProps<'div'> & VariantProps<typeof skeletonVariants>;

export function Skeleton({ className, size = 'default', ...props }: SkeletonProps): ReactElement {
	return (
		<div
			data-slot="skeleton"
			aria-hidden="true"
			className={cn(skeletonVariants({ size, className }))}
			{...props}
		/>
	);
}
