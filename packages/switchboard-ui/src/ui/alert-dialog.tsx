// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { AlertDialog as AlertDialogPrimitive } from '@base-ui/react/alert-dialog';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

import { Button, type ButtonProps } from './button';

export function AlertDialog(props: AlertDialogPrimitive.Root.Props): ReactElement {
	return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />;
}

export function AlertDialogTrigger(props: AlertDialogPrimitive.Trigger.Props): ReactElement {
	return <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />;
}

export function AlertDialogContent({
	className,
	...props
}: AlertDialogPrimitive.Popup.Props): ReactElement {
	return (
		<AlertDialogPrimitive.Portal>
			<AlertDialogPrimitive.Backdrop
				data-slot="alert-dialog-overlay"
				className="fixed inset-0 z-50 bg-backdrop backdrop-blur-xs transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0"
			/>
			<AlertDialogPrimitive.Popup
				data-slot="alert-dialog-content"
				className={cn(
					'fixed top-1/2 left-1/2 z-50 grid w-full max-w-md -translate-x-1/2 -translate-y-1/2 gap-5 rounded-xl border border-border-strong bg-card p-6 text-card-foreground shadow-2xl outline-none transition-all duration-150 sm:p-7 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0',
					className,
				)}
				{...props}
			/>
		</AlertDialogPrimitive.Portal>
	);
}

export function AlertDialogHeader({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="alert-dialog-header"
			className={cn('flex flex-col gap-1.5', className)}
			{...props}
		/>
	);
}

export function AlertDialogFooter({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="alert-dialog-footer"
			className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
			{...props}
		/>
	);
}

/**
 * `destructive`: the warning title of a confirm-before-destroying dialog. `ceremony`: the larger
 * neutral heading of a sign-in style ceremony (for example the step-up confirmation dialog).
 */
const alertDialogTitleToneClasses = {
	destructive: 'text-base font-semibold text-destructive',
	warning: 'text-base font-semibold text-warning',
	ceremony: 'text-lg leading-tight font-semibold tracking-tight text-foreground',
} as const;

export function AlertDialogTitle({
	className,
	tone = 'destructive',
	...props
}: AlertDialogPrimitive.Title.Props & {
	readonly tone?: keyof typeof alertDialogTitleToneClasses;
}): ReactElement {
	return (
		<AlertDialogPrimitive.Title
			data-slot="alert-dialog-title"
			className={cn(alertDialogTitleToneClasses[tone], className)}
			{...props}
		/>
	);
}

export function AlertDialogDescription({
	className,
	...props
}: AlertDialogPrimitive.Description.Props): ReactElement {
	return (
		<AlertDialogPrimitive.Description
			data-slot="alert-dialog-description"
			className={cn('text-sm text-muted-foreground', className)}
			{...props}
		/>
	);
}

export function AlertDialogAction({
	variant = 'destructive-solid',
	...props
}: ButtonProps): ReactElement {
	return <Button data-slot="alert-dialog-action" variant={variant} {...props} />;
}

export function AlertDialogCancel({
	className,
	variant = 'secondary',
	...props
}: AlertDialogPrimitive.Close.Props & Pick<ButtonProps, 'variant'>): ReactElement {
	return (
		<AlertDialogPrimitive.Close
			data-slot="alert-dialog-cancel"
			className={cn(className)}
			render={<Button variant={variant} />}
			{...props}
		/>
	);
}
