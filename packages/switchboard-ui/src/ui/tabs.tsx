// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import { cn } from 'cn';
import type { ReactElement } from 'react';

export function Tabs({
	className,
	gap = 'default',
	...props
}: TabsPrimitive.Root.Props & { readonly gap?: 'default' | 'none' }): ReactElement {
	return (
		<TabsPrimitive.Root
			data-slot="tabs"
			className={cn('flex flex-col', gap === 'none' ? 'gap-0' : 'gap-4', className)}
			{...props}
		/>
	);
}

const tabsListLayoutClasses = {
	grid: 'grid h-9 w-full grid-cols-2 items-center gap-0.5 rounded-md border border-border bg-input p-0.5',
	inline:
		'inline-grid h-8 w-auto grid-flow-col grid-cols-none items-center gap-0.5 rounded-md border border-border bg-input p-0.5',
	fit: 'inline-grid h-8 w-fit shrink-0 grid-cols-2 items-center gap-0.5 rounded-md border border-border bg-input p-0.5',
	workbench:
		'flex h-phone-segment sm:h-8 w-full min-w-0 items-center gap-0.5 rounded-lg border border-wb-border bg-wb-input p-0.5',
} as const;

export function TabsList({
	className,
	children,
	layout = 'grid',
	variant = 'segmented',
	placement = 'page',
	...props
}: TabsPrimitive.List.Props & {
	/**
	 * `grid`: two equal full-width columns. `inline`: shrinks to its tabs, one column per tab, so
	 * any number of tabs sits in a row. `fit`: two equal columns sized to the wider tab, never
	 * shrunk by a flex row (for example beside a page title). `workbench` gives the recessed
	 * list segment bar room for variable-width labels.
	 */
	readonly layout?: keyof typeof tabsListLayoutClasses;
	readonly placement?: 'page' | 'topbar';
	readonly variant?: 'segmented' | 'underline';
}): ReactElement {
	return (
		<TabsPrimitive.List
			data-slot="tabs-list"
			data-variant={variant}
			data-placement={placement}
			data-underline-placement={variant === 'underline' ? placement : undefined}
			data-layout={layout}
			className={cn(
				'group/tabs-list relative isolate',
				variant === 'underline'
					? placement === 'topbar'
						? 'tabs-underline-topbar'
						: 'flex w-full tabs-underline-page'
					: tabsListLayoutClasses[layout],
				className,
			)}
			{...props}
		>
			{children}
			<TabsPrimitive.Indicator
				data-slot="tabs-indicator"
				className={
					variant === 'underline'
						? cn('tabs-underline-indicator', placement === 'topbar' ? 'bottom-0' : '-bottom-px')
						: cn(
								'tabs-sliding-indicator',
								layout === 'workbench' ? 'bg-wb-raised' : 'bg-control-active',
							)
				}
			/>
		</TabsPrimitive.List>
	);
}

export function TabsTrigger({
	className,
	size = 'default',
	phoneHitbox = false,
	...props
}: TabsPrimitive.Tab.Props & {
	readonly size?: 'default' | 'sm';
	readonly phoneHitbox?: boolean;
}): ReactElement {
	return (
		<TabsPrimitive.Tab
			data-slot="tabs-trigger"
			className={cn(
				'tabs-trigger transition duration-100 active:scale-98 active:text-foreground motion-reduce:active:scale-100',
				phoneHitbox && 'sb-phone-hitbox min-w-0',
				size === 'sm' ? 'h-full px-2' : 'h-full px-3',
				className,
			)}
			{...props}
		/>
	);
}

export function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props): ReactElement {
	return (
		<TabsPrimitive.Panel
			data-slot="tabs-content"
			className={cn('outline-none', className)}
			{...props}
		/>
	);
}
