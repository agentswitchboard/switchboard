// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Drawer as DrawerPrimitive } from '@base-ui/react/drawer';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { XIcon } from 'lucide-react';
import {
	createContext,
	useContext,
	useSyncExternalStore,
	type ComponentProps,
	type ReactElement,
} from 'react';

import { Button } from './button';

export type DrawerDirection = 'right' | 'bottom';
export type DrawerSize = 'sm' | 'md' | 'lg';

const DESKTOP_MEDIA_QUERY = '(min-width: 768px)';

const DrawerDirectionContext = createContext<DrawerDirection>('right');

const drawerViewportVariants = cva('fixed inset-0 z-50 flex', {
	variants: {
		direction: {
			right: 'items-stretch justify-end',
			bottom: 'items-end justify-center',
		},
	},
	defaultVariants: {
		direction: 'right',
	},
});

const drawerContentVariants = cva(
	'relative flex w-full flex-col bg-rail text-foreground shadow-2xl outline-none transition-transform duration-200 ease-out data-ending-style:opacity-0 data-starting-style:opacity-0',
	{
		variants: {
			direction: {
				right:
					'h-dvh border-l border-border data-ending-style:translate-x-full data-starting-style:translate-x-full',
				bottom:
					'max-h-dvh rounded-t-xl border-t border-border data-ending-style:translate-y-full data-starting-style:translate-y-full',
			},
			size: {
				sm: '',
				md: '',
				lg: '',
			},
		},
		compoundVariants: [
			{ direction: 'right', size: 'sm', className: 'max-w-md' },
			{ direction: 'right', size: 'md', className: 'max-w-lg' },
			{ direction: 'right', size: 'lg', className: 'max-w-xl' },
		],
		defaultVariants: {
			direction: 'right',
			size: 'md',
		},
	},
);

function readResponsiveDrawerDirection(): DrawerDirection {
	if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
		return 'right';
	}
	return window.matchMedia(DESKTOP_MEDIA_QUERY).matches ? 'right' : 'bottom';
}

function subscribeResponsiveDrawerDirection(listener: () => void): () => void {
	if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
		return (): void => {};
	}
	const mediaQueryList = window.matchMedia(DESKTOP_MEDIA_QUERY);
	mediaQueryList.addEventListener('change', listener);
	return (): void => {
		mediaQueryList.removeEventListener('change', listener);
	};
}

/**
 * Resolves drawer direction from viewport width (`right` at `md+`, `bottom` below `md`)
 * with an SSR-safe `'right'` default.
 */
export function useResponsiveDrawerDirection(): DrawerDirection {
	return useSyncExternalStore(
		subscribeResponsiveDrawerDirection,
		readResponsiveDrawerDirection,
		(): DrawerDirection => 'right',
	);
}

export type DrawerProps = Omit<DrawerPrimitive.Root.Props, 'swipeDirection'> & {
	readonly direction?: DrawerDirection | undefined;
	readonly swipeDirection?: DrawerPrimitive.Root.Props['swipeDirection'];
};

export function Drawer({
	direction = 'right',
	swipeDirection,
	...props
}: DrawerProps): ReactElement {
	const resolvedSwipeDirection = swipeDirection ?? (direction === 'bottom' ? 'down' : 'right');
	return (
		<DrawerDirectionContext value={direction}>
			<DrawerPrimitive.Root data-slot="drawer" swipeDirection={resolvedSwipeDirection} {...props} />
		</DrawerDirectionContext>
	);
}

export function DrawerTrigger(props: DrawerPrimitive.Trigger.Props): ReactElement {
	return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

export function DrawerPortal(props: DrawerPrimitive.Portal.Props): ReactElement | null {
	return <DrawerPrimitive.Portal data-slot="drawer-portal" {...props} />;
}

export function DrawerClose(props: DrawerPrimitive.Close.Props): ReactElement {
	return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />;
}

export function DrawerBackdrop({
	className,
	...props
}: DrawerPrimitive.Backdrop.Props): ReactElement {
	return (
		<DrawerPrimitive.Backdrop
			data-slot="drawer-overlay"
			className={cn(
				'fixed inset-0 z-50 bg-backdrop backdrop-blur-xs transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0',
				className,
			)}
			{...props}
		/>
	);
}

export const DrawerOverlay = DrawerBackdrop;

export type DrawerContentProps = DrawerPrimitive.Popup.Props &
	VariantProps<typeof drawerContentVariants> & {
		readonly direction?: DrawerDirection | undefined;
		readonly size?: DrawerSize | undefined;
		readonly showCloseButton?: boolean | undefined;
		readonly showHandle?: boolean | undefined;
	};

export function DrawerContent({
	className,
	children,
	direction,
	size = 'md',
	showCloseButton = true,
	showHandle,
	...props
}: DrawerContentProps): ReactElement {
	const contextDirection = useContext(DrawerDirectionContext);
	const resolvedDirection = direction ?? contextDirection;
	const shouldShowHandle = showHandle ?? resolvedDirection === 'bottom';

	return (
		<DrawerPortal>
			<DrawerBackdrop />
			<DrawerPrimitive.Viewport
				data-slot="drawer-viewport"
				data-direction={resolvedDirection}
				className={cn(drawerViewportVariants({ direction: resolvedDirection }))}
			>
				<DrawerPrimitive.Popup
					data-slot="drawer-content"
					data-direction={resolvedDirection}
					data-size={size}
					className={cn(drawerContentVariants({ direction: resolvedDirection, size }), className)}
					{...props}
				>
					{shouldShowHandle ? (
						<div
							aria-hidden="true"
							data-slot="drawer-handle"
							className="mx-auto mt-3 mb-1 h-1.5 w-12 shrink-0 rounded-full bg-border-strong"
						/>
					) : null}
					<DrawerPrimitive.Content
						data-slot="drawer-inner"
						className="flex min-h-0 flex-1 flex-col"
					>
						{children}
					</DrawerPrimitive.Content>
					{showCloseButton ? (
						<div className="absolute top-4 right-4 flex">
							<DrawerPrimitive.Close
								data-slot="drawer-close"
								render={<Button variant="ghost" size="icon" />}
							>
								<XIcon aria-hidden="true" />
								<span className="sr-only">Close</span>
							</DrawerPrimitive.Close>
						</div>
					) : null}
				</DrawerPrimitive.Popup>
			</DrawerPrimitive.Viewport>
		</DrawerPortal>
	);
}

export function DrawerHeader({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="drawer-header"
			className={cn(
				'flex shrink-0 flex-col gap-1 border-b border-border-subtle px-6 pt-5 pb-4 pr-12',
				className,
			)}
			{...props}
		/>
	);
}

export function DrawerTitle({ className, ...props }: DrawerPrimitive.Title.Props): ReactElement {
	return (
		<DrawerPrimitive.Title
			data-slot="drawer-title"
			className={cn('text-base font-semibold text-foreground', className)}
			{...props}
		/>
	);
}

export function DrawerDescription({
	className,
	...props
}: DrawerPrimitive.Description.Props): ReactElement {
	return (
		<DrawerPrimitive.Description
			data-slot="drawer-description"
			className={cn('text-sm text-muted-foreground', className)}
			{...props}
		/>
	);
}

export function DrawerBody({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="drawer-body"
			className={cn('min-h-0 flex-1 overflow-y-auto px-6 py-4', className)}
			{...props}
		/>
	);
}

export function DrawerFooter({ className, ...props }: ComponentProps<'div'>): ReactElement {
	return (
		<div
			data-slot="drawer-footer"
			className={cn(
				'mt-auto flex shrink-0 items-center justify-end gap-2 border-t border-border-subtle px-6 py-4',
				className,
			)}
			{...props}
		/>
	);
}

export { drawerContentVariants };
