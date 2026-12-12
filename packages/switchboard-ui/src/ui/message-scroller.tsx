// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import {
	MessageScroller as MessageScrollerPrimitive,
	useMessageScroller,
	useMessageScrollerScrollable,
	useMessageScrollerVisibility,
} from '@shadcn/react/message-scroller';
import { cn } from 'cn';
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';
import type { ComponentProps, ReactElement } from 'react';

import { Button } from './button';

function MessageScrollerProvider(
	props: ComponentProps<typeof MessageScrollerPrimitive.Provider>,
): ReactElement {
	return <MessageScrollerPrimitive.Provider {...props} />;
}

function MessageScroller({
	className,
	...props
}: ComponentProps<typeof MessageScrollerPrimitive.Root>): ReactElement {
	return (
		<MessageScrollerPrimitive.Root
			data-slot="message-scroller"
			className={cn(
				'group/message-scroller relative flex size-full min-h-0 flex-col overflow-hidden',
				className,
			)}
			{...props}
		/>
	);
}

function MessageScrollerViewport({
	className,
	...props
}: ComponentProps<typeof MessageScrollerPrimitive.Viewport>): ReactElement {
	return (
		<MessageScrollerPrimitive.Viewport
			data-slot="message-scroller-viewport"
			className={cn(
				'size-full min-h-0 min-w-0 scroll-fade-b scrollbar-thin scrollbar-gutter-stable overflow-y-auto overscroll-contain contain-content rounded-sm text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-pending-scroll:invisible',
				className,
			)}
			{...props}
		/>
	);
}

function MessageScrollerContent({
	className,
	...props
}: ComponentProps<typeof MessageScrollerPrimitive.Content>): ReactElement {
	return (
		<MessageScrollerPrimitive.Content
			data-slot="message-scroller-content"
			className={cn('flex h-max min-h-full flex-col gap-2', className)}
			{...props}
		/>
	);
}

function MessageScrollerItem({
	className,
	scrollAnchor = false,
	...props
}: ComponentProps<typeof MessageScrollerPrimitive.Item>): ReactElement {
	return (
		<MessageScrollerPrimitive.Item
			data-slot="message-scroller-item"
			scrollAnchor={scrollAnchor}
			className={cn('min-w-0 shrink-0', className)}
			{...props}
		/>
	);
}

function MessageScrollerButton({
	behavior,
	direction = 'end',
	className,
	children,
	render,
	variant = 'secondary',
	size = 'icon-xs',
	...props
}: ComponentProps<typeof MessageScrollerPrimitive.Button> &
	Pick<ComponentProps<typeof Button>, 'variant' | 'size'>): ReactElement {
	return (
		<MessageScrollerPrimitive.Button
			data-slot="message-scroller-button"
			data-direction={direction}
			data-variant={variant}
			data-size={size}
			direction={direction}
			behavior={
				behavior ??
				(typeof window !== 'undefined' &&
				window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
					? 'instant'
					: 'smooth')
			}
			className={cn(
				'absolute left-1/2 -translate-x-1/2 rounded-full border-border bg-elevated text-foreground shadow-lg transition duration-200 hover:bg-accent data-[active=false]:invisible data-[active=false]:pointer-events-none data-[active=false]:opacity-0 motion-reduce:transition-none',
				direction === 'end' ? 'bottom-2' : 'top-2',
				className,
			)}
			render={render ?? <Button variant={variant} size={size} />}
			{...props}
		>
			{children ?? (
				<>
					{direction === 'end' ? (
						<ArrowDownIcon aria-hidden="true" />
					) : (
						<ArrowUpIcon aria-hidden="true" />
					)}
					<span className="sr-only">
						{direction === 'end' ? 'Scroll to end' : 'Scroll to start'}
					</span>
				</>
			)}
		</MessageScrollerPrimitive.Button>
	);
}

export {
	MessageScrollerProvider,
	MessageScroller,
	MessageScrollerViewport,
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerButton,
	useMessageScroller,
	useMessageScrollerScrollable,
	useMessageScrollerVisibility,
};
