// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuTrigger = MenuPrimitive.Trigger;

export function DropdownMenuContent({
	className,
	side = 'top',
	align = 'start',
	sideOffset = 6,
	...props
}: MenuPrimitive.Popup.Props & {
	readonly side?: MenuPrimitive.Positioner.Props['side'];
	readonly align?: MenuPrimitive.Positioner.Props['align'];
	readonly sideOffset?: number;
}): ReactElement {
	return (
		<MenuPrimitive.Portal>
			<MenuPrimitive.Positioner side={side} align={align} sideOffset={sideOffset} className="z-50">
				<MenuPrimitive.Popup
					data-slot="dropdown-menu-content"
					className={cn(
						'min-w-48 rounded-lg border border-border-strong bg-popover p-1 text-popover-foreground shadow-xl outline-none',
						className,
					)}
					{...props}
				/>
			</MenuPrimitive.Positioner>
		</MenuPrimitive.Portal>
	);
}

export function DropdownMenuItem({
	className,
	variant = 'default',
	...props
}: MenuPrimitive.Item.Props & {
	readonly variant?: 'default' | 'destructive';
}): ReactElement {
	return (
		<MenuPrimitive.Item
			data-slot="dropdown-menu-item"
			className={cn(
				'flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium outline-none select-none data-highlighted:bg-accent',
				variant === 'destructive'
					? 'text-destructive data-highlighted:bg-destructive-tint'
					: 'text-foreground',
				className,
			)}
			{...props}
		/>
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
