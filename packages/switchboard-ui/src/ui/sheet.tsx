// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Dialog as SheetPrimitive } from '@base-ui/react/dialog';
import { cn } from 'cn';
import { XIcon } from 'lucide-react';
import type { ComponentProps, ReactElement } from 'react';

import { Button } from './button';

export function Sheet(props: SheetPrimitive.Root.Props): ReactElement {
	return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

export function SheetTrigger(props: SheetPrimitive.Trigger.Props): ReactElement {
	return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

export function SheetClose(props: SheetPrimitive.Close.Props): ReactElement {
	return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

export function SheetContent({
	className,
	children,
	side = 'right',
	showCloseButton = true,
	padding = 'default',
	size = 'default',
	...props
}: SheetPrimitive.Popup.Props & {
	readonly side?: 'left' | 'right';
	readonly showCloseButton?: boolean;
	/**
	 * Inner padding. `flush` lets a full-width header row sit on the sheet's top edge (the phone
	 * navigation drawer lines its header up with the app's top bar); its content pads itself.
	 */
	readonly padding?: 'default' | 'flush';
	/** Right-side sheet width from `sm` up. `lg` fits a multi-column table (workspace members). */
	readonly size?: 'default' | 'lg';
}): ReactElement {
	return (
		<SheetPrimitive.Portal>
			<SheetPrimitive.Backdrop
				data-slot="sheet-overlay"
				className="fixed inset-0 z-50 bg-backdrop backdrop-blur-xs transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0"
			/>
			<SheetPrimitive.Popup
				data-slot="sheet-content"
				data-side={side}
				className={cn(
					'fixed inset-y-0 z-50 flex w-full max-w-md flex-col bg-rail text-foreground shadow-2xl outline-none transition-transform duration-200 ease-out data-ending-style:opacity-0 data-starting-style:opacity-0',
					padding === 'flush' ? 'gap-0 p-0' : 'gap-6 p-6 sm:p-7',
					side === 'right'
						? 'right-0 border-l border-border data-ending-style:translate-x-10 data-starting-style:translate-x-10'
						: 'left-0 max-w-xs border-r border-border data-ending-style:-translate-x-10 data-starting-style:-translate-x-10',
					size === 'lg' ? 'sm:max-w-lg' : undefined,
					className,
				)}
				{...props}
			>
				{children}
				{showCloseButton ? (
					<div className="absolute top-4 right-4 flex">
						<SheetPrimitive.Close
							data-slot="sheet-close"
							render={<Button variant="ghost" size="icon" />}
						>
							<XIcon />
							<span className="sr-only">Close</span>
						</SheetPrimitive.Close>
					</div>
				) : null}
			</SheetPrimitive.Popup>
		</SheetPrimitive.Portal>
	);
}

export function SheetHeader({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="sheet-header"
			className={cn('flex flex-col gap-1 pr-8', className)}
			{...props}
		/>
	);
}

export function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props): ReactElement {
	return (
		<SheetPrimitive.Title
			data-slot="sheet-title"
			className={cn('text-base font-semibold text-foreground', className)}
			{...props}
		/>
	);
}

export function SheetDescription({
	className,
	...props
}: SheetPrimitive.Description.Props): ReactElement {
	return (
		<SheetPrimitive.Description
			data-slot="sheet-description"
			className={cn('text-sm text-muted-foreground', className)}
			{...props}
		/>
	);
}

export function SheetFooter({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="sheet-footer"
			className={cn('mt-auto flex items-center gap-2 pt-4', className)}
			{...props}
		/>
	);
}
