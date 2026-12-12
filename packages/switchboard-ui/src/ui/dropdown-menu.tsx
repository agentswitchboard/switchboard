// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import type { ComponentProps, ReactElement } from 'react';

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuGroup = MenuPrimitive.Group;
export const DropdownMenuRadioGroup = MenuPrimitive.RadioGroup;

const dropdownMenuTriggerVariants = cva('', {
	variants: {
		variant: {
			/** Base UI's unstyled trigger, as exported before variants existed. */
			unstyled: '',
			/** Bordered rail selector (organization switcher). */
			'rail-select':
				'flex cursor-pointer items-center justify-between gap-2 rounded-md border border-border-subtle bg-card/40 px-2.5 py-1.5 text-sm font-medium text-foreground transition-colors outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring',
			/** Full-width rail row (account menu) that highlights on hover. */
			row: 'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors outline-none hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-ring',
			/** The top bar's organization mark over the rail (opens the organization switcher). */
			'rail-icon':
				'grid cursor-pointer place-items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-45',
			/** The rail's circular account avatar (opens the account menu). */
			'rail-avatar':
				'grid cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring',
			/** 26px agent-header control (the location menu: current location icon and a caret). */
			'agent-control':
				'inline-flex h-agent-control cursor-pointer items-center gap-0.5 rounded-md border border-wb-border bg-elevated pr-1 pl-1.5 text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent data-popup-open:text-foreground',
			/** The label inside a filter chip, beside its independent clear button. */
			'filter-chip':
				'flex h-full min-w-0 cursor-pointer items-center gap-1 rounded-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring',
			/** Chevron half of a positive split button (`Allow once | ▾`). */
			'positive-split':
				'inline-flex cursor-pointer items-center justify-center rounded-r-md border-y border-r border-positive-border bg-positive-tint px-2 text-positive transition-colors outline-none hover:bg-positive/20 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45',
		},
	},
	defaultVariants: {
		variant: 'unstyled',
	},
});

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
	className,
	side = 'top',
	align = 'start',
	sideOffset = 6,
	width = 'default',
	...props
}: MenuPrimitive.Popup.Props &
	VariantProps<typeof dropdownMenuContentVariants> & {
		readonly side?: MenuPrimitive.Positioner.Props['side'];
		readonly align?: MenuPrimitive.Positioner.Props['align'];
		readonly sideOffset?: number;
	}): ReactElement {
	return (
		<MenuPrimitive.Portal>
			<MenuPrimitive.Positioner side={side} align={align} sideOffset={sideOffset} className="z-50">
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
