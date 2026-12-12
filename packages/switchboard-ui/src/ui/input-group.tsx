// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, MouseEvent, ReactElement } from 'react';

import { Button } from './button';
import { Input } from './input';
import { Textarea } from './textarea';

function InputGroup({
	className,
	variant = 'default',
	...props
}: ComponentProps<'div'> & { readonly variant?: 'default' | 'composer' }): ReactElement {
	return (
		<div
			data-slot="input-group"
			role="group"
			className={cn(
				'group/input-group relative flex h-9 w-full min-w-0 items-center rounded-md border border-border bg-input transition-colors outline-none focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/25 has-aria-invalid:border-destructive has-aria-invalid:ring-destructive-tint has-[>textarea]:h-auto has-data-[align=block-end]:h-auto has-data-[align=block-end]:flex-col has-data-[align=block-start]:h-auto has-data-[align=block-start]:flex-col',
				variant === 'composer' &&
					'h-auto gap-2 rounded-lg border-border-strong bg-transparent py-1 pr-1 pl-3',
				className,
			)}
			{...props}
		/>
	);
}

const inputGroupAddonVariants = cva(
	"flex h-auto cursor-text items-center justify-center gap-1 py-2 text-xs/relaxed font-medium text-muted-foreground select-none group-data-[disabled=true]/input-group:opacity-50 **:data-[slot=kbd]:rounded-sm **:data-[slot=kbd]:bg-muted-foreground/10 **:data-[slot=kbd]:px-1 **:data-[slot=kbd]:text-xs [&>svg:not([class*='size-'])]:size-3.5",
	{
		variants: {
			align: {
				'inline-start': 'order-first pl-2 has-[>button]:-ml-1 has-[>kbd]:-ml-1',
				'inline-end': 'order-last pr-2 has-[>button]:-mr-1 has-[>kbd]:-mr-1',
				'block-start':
					'order-first w-full justify-start px-2 pt-2 group-has-[>input]/input-group:pt-2 [.border-b]:pb-2',
				'block-end':
					'order-last w-full justify-start px-2 pb-2 group-has-[>input]/input-group:pb-2 [.border-t]:pt-2',
			},
		},
		defaultVariants: {
			align: 'inline-start',
		},
	},
);

function InputGroupAddon({
	className,
	align = 'inline-start',
	...props
}: ComponentProps<'div'> & VariantProps<typeof inputGroupAddonVariants>): ReactElement {
	return (
		<div
			role="group"
			data-slot="input-group-addon"
			data-align={align}
			className={cn(inputGroupAddonVariants({ align }), className)}
			onClick={(event: MouseEvent<HTMLDivElement>): void => {
				if (event.target instanceof Element && event.target.closest('button')) {
					return;
				}
				event.currentTarget.parentElement
					?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
					?.focus();
			}}
			{...props}
		/>
	);
}

const inputGroupButtonVariants = cva(
	'flex items-center gap-2 rounded-md text-xs/relaxed shadow-none',
	{
		variants: {
			size: {
				xs: "h-5 gap-1 rounded-sm px-1 [&>svg:not([class*='size-'])]:size-3",
				sm: 'gap-1',
				'icon-xs': 'size-6 p-0 has-[>svg]:p-0',
				'icon-sm': 'size-7 p-0 has-[>svg]:p-0',
			},
		},
		defaultVariants: {
			size: 'xs',
		},
	},
);

function InputGroupButton({
	className,
	type = 'button',
	variant = 'ghost',
	size = 'xs',
	...props
}: Omit<ComponentProps<typeof Button>, 'size' | 'type' | 'variant'> &
	VariantProps<typeof inputGroupButtonVariants> & {
		readonly variant?: ComponentProps<typeof Button>['variant'] | 'send';
		readonly type?: 'button' | 'submit' | 'reset';
	}): ReactElement {
	return (
		<Button
			type={type}
			size={size === 'icon-sm' ? 'icon-xs' : size}
			data-size={size}
			variant={variant === 'send' ? 'ghost' : variant}
			className={cn(
				inputGroupButtonVariants({ size }),
				variant === 'send' &&
					'cursor-pointer rounded-full bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground',
				className,
			)}
			{...props}
		/>
	);
}

function InputGroupText({ className, ...props }: ComponentProps<'span'>): ReactElement {
	return (
		<span
			className={cn(
				"flex items-center gap-2 text-xs/relaxed text-muted-foreground [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
				className,
			)}
			{...props}
		/>
	);
}

function InputGroupInput({ className, ...props }: ComponentProps<'input'>): ReactElement {
	return (
		<Input
			data-slot="input-group-control"
			className={cn(
				'flex-1 rounded-none border-0 bg-transparent shadow-none ring-0 focus-visible:ring-0 aria-invalid:ring-0',
				className,
			)}
			{...props}
		/>
	);
}

function InputGroupTextarea({ className, ...props }: ComponentProps<'textarea'>): ReactElement {
	return (
		<Textarea
			data-slot="input-group-control"
			className={cn(
				'flex-1 resize-none rounded-none border-0 bg-transparent py-2 shadow-none ring-0 focus-visible:ring-0 aria-invalid:ring-0',
				className,
			)}
			{...props}
		/>
	);
}

export {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupText,
	InputGroupInput,
	InputGroupTextarea,
};
