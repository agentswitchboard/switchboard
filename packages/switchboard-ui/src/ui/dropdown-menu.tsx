// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import type { ComponentProps, ReactElement } from 'react';

import { dropdownMenuTriggerVariants } from './menu-trigger-variants';

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuGroup = MenuPrimitive.Group;
export const DropdownMenuRadioGroup = MenuPrimitive.RadioGroup;

export type DropdownMenuTriggerProps = MenuPrimitive.Trigger.Props &
	VariantProps<typeof dropdownMenuTriggerVariants>;

export function DropdownMenuTrigger({
	className,
	variant = 'unstyled',
	...props
}: DropdownMenuTriggerProps): ReactElement {
	return (
		<MenuPrimitive.Trigger
			data-slot="dropdown-menu-trigger"
			className={cn(dropdownMenuTriggerVariants({ variant }), className)}
			{...props}
		/>
	);
}

const dropdownMenuContentVariants = cva(
	'rounded-lg border border-border-strong bg-popover p-1 text-popover-foreground shadow-xl outline-none',
	{
		variants: {
			width: {
				default: 'min-w-48',
				/** Room for a label, a lifetime badge, and a description line per item. */
				wide: 'min-w-60',
			},
		},
		defaultVariants: {
			width: 'default',
		},
	},
);

export function DropdownMenuContent({
	anchor,
	className,
	side = 'top',
	align = 'start',
	sideOffset = 6,
	width = 'default',
	...props
}: MenuPrimitive.Popup.Props &
	VariantProps<typeof dropdownMenuContentVariants> & {
		readonly anchor?: MenuPrimitive.Positioner.Props['anchor'];
		readonly side?: MenuPrimitive.Positioner.Props['side'];
		readonly align?: MenuPrimitive.Positioner.Props['align'];
		readonly sideOffset?: number;
	}): ReactElement {
	return (
		<MenuPrimitive.Portal>
			<MenuPrimitive.Positioner
				anchor={anchor}
				side={side}
				align={align}
				sideOffset={sideOffset}
				className="z-50"
			>
				<MenuPrimitive.Popup
					data-slot="dropdown-menu-content"
					className={cn(dropdownMenuContentVariants({ width }), className)}
					{...props}
				/>
			</MenuPrimitive.Positioner>
		</MenuPrimitive.Portal>
	);
}

const dropdownMenuItemVariants = cva(
	'flex cursor-pointer rounded-md px-2.5 text-xs font-medium outline-none select-none data-highlighted:bg-accent',
	{
		variants: {
			variant: {
				default: 'text-foreground',
				destructive: 'text-destructive data-highlighted:bg-destructive-tint',
			},
			layout: {
				inline: 'items-center gap-2 py-1.5',
				/** Title row above a secondary description line. */
				stacked: 'flex-col items-start gap-0.5 py-2',
			},
		},
		defaultVariants: {
			variant: 'default',
			layout: 'inline',
		},
	},
);

export function DropdownMenuItem({
	className,
	variant = 'default',
	layout = 'inline',
	...props
}: MenuPrimitive.Item.Props & VariantProps<typeof dropdownMenuItemVariants>): ReactElement {
	return (
		<MenuPrimitive.Item
			data-slot="dropdown-menu-item"
			className={cn(dropdownMenuItemVariants({ variant, layout }), className)}
			{...props}
		/>
	);
}

export function DropdownMenuLabel({
	className,
	...props
}: MenuPrimitive.GroupLabel.Props): ReactElement {
	return (
		<MenuPrimitive.GroupLabel
			data-slot="dropdown-menu-label"
			className={cn(
				'px-2.5 py-1.5 text-xs font-semibold uppercase tracking-wider text-faint-foreground',
				className,
			)}
			{...props}
		/>
	);
}

export function DropdownMenuRadioItem({
	className,
	children,
	...props
}: MenuPrimitive.RadioItem.Props): ReactElement {
	return (
		<MenuPrimitive.RadioItem
			data-slot="dropdown-menu-radio-item"
			className={cn(
				'flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium text-foreground outline-none select-none data-highlighted:bg-accent',
				className,
			)}
			{...props}
		>
			<span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
			<MenuPrimitive.RadioItemIndicator className="shrink-0 text-primary-text">
				<CheckIcon className="size-3.5" aria-hidden="true" />
			</MenuPrimitive.RadioItemIndicator>
		</MenuPrimitive.RadioItem>
	);
}

export function DropdownMenuSeparator({
	className,
	...props
}: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="dropdown-menu-separator"
			role="separator"
			className={cn('my-1 h-px bg-border-subtle', className)}
			{...props}
		/>
	);
}
