// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { mergeProps } from '@base-ui/react/merge-props';
import { useRender } from '@base-ui/react/use-render';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

function BubbleGroup({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="bubble-group"
			className={cn('flex min-w-0 flex-col gap-2', className)}
			{...props}
		/>
	);
}

const bubbleVariants = cva(
	'group/bubble relative flex w-fit max-w-4/5 min-w-0 flex-col gap-1 group-data-[align=end]/message:self-end data-[align=end]:self-end data-[variant=ghost]:max-w-full',
	{
		variants: {
			variant: {
				default:
					'*:data-[slot=bubble-content]:bg-primary *:data-[slot=bubble-content]:text-primary-foreground [&>button:hover]:bg-primary/80 [&>a:hover]:bg-primary/80',
				secondary:
					'*:data-[slot=bubble-content]:bg-secondary *:data-[slot=bubble-content]:text-secondary-foreground [&>button:hover]:bg-accent [&>a:hover]:bg-accent',
				muted:
					'*:data-[slot=bubble-content]:bg-muted [&>button:hover]:bg-accent [&>a:hover]:bg-accent',
				tinted:
					'*:data-[slot=bubble-content]:bg-primary-tint *:data-[slot=bubble-content]:text-foreground [&>button:hover]:bg-primary/20 [&>a:hover]:bg-primary/20',
				outline:
					'*:data-[slot=bubble-content]:border-border *:data-[slot=bubble-content]:bg-background [&>button:hover]:bg-accent [&>a:hover]:bg-accent',
				ghost:
					'*:data-[slot=bubble-content]:rounded-none *:data-[slot=bubble-content]:bg-transparent *:data-[slot=bubble-content]:p-0 [&>button:hover]:bg-muted [&>a:hover]:bg-muted',
				destructive:
					'*:data-[slot=bubble-content]:bg-destructive-tint *:data-[slot=bubble-content]:text-destructive [&>button:hover]:bg-destructive/20 [&>a:hover]:bg-destructive/20',
			},
		},
		defaultVariants: {
			variant: 'default',
		},
	},
);

function Bubble({
	variant = 'default',
	align = 'start',
	className,
	...props
}: ComponentProps<'div'> &
	VariantProps<typeof bubbleVariants> & {
		readonly align?: 'start' | 'end';
	}): ReactElement {
	return (
		<div
			data-slot="bubble"
			data-variant={variant}
			data-align={align}
			className={cn(bubbleVariants({ variant }), className)}
			{...props}
		/>
	);
}

function BubbleContent({
	className,
	render,
	...props
}: useRender.ComponentProps<'div'>): ReactElement {
	return useRender({
		defaultTagName: 'div',
		props: mergeProps<'div'>(
			{
				className: cn(
					'w-fit max-w-full min-w-0 overflow-hidden rounded-lg border border-transparent px-2.5 py-1.5 text-xs/relaxed wrap-break-word group-data-[align=end]/bubble:self-end text-left transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30',
					className,
				),
			},
			props,
		),
		render,
		state: {
			slot: 'bubble-content',
		},
	});
}

const bubbleReactionsVariants = cva(
	'absolute z-10 flex w-fit shrink-0 items-center justify-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-xs ring-2 ring-card has-[button]:p-0',
	{
		variants: {
			side: {
				top: 'top-0 -translate-y-3/4',
				bottom: 'bottom-0 translate-y-3/4',
			},
			align: {
				start: 'left-3',
				end: 'right-3',
			},
		},
		defaultVariants: {
			side: 'bottom',
			align: 'end',
		},
	},
);

function BubbleReactions({
	side = 'bottom',
	align = 'end',
	className,
	...props
}: ComponentProps<'div'> & {
	readonly align?: 'start' | 'end';
	readonly side?: 'top' | 'bottom';
}): ReactElement {
	return (
		<div
			data-slot="bubble-reactions"
			data-align={align}
			data-side={side}
			className={cn(bubbleReactionsVariants({ side, align }), className)}
			{...props}
		/>
	);
}

export { BubbleGroup, Bubble, BubbleContent, BubbleReactions };
