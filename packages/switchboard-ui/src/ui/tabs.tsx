// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import { cn } from 'cn';
import type { ReactElement } from 'react';

export function Tabs({ className, ...props }: TabsPrimitive.Root.Props): ReactElement {
	return (
		<TabsPrimitive.Root
			data-slot="tabs"
			className={cn('flex flex-col gap-4', className)}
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
		'flex h-auto sm:h-8 w-full min-w-0 items-center gap-0.5 rounded-lg border border-wb-border bg-wb-input p-0.5',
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
						? 'inline-flex h-full items-stretch gap-4 rounded-none border-0 bg-transparent p-0'
						: 'flex w-full items-center gap-4 rounded-none border-0 border-b border-border bg-transparent p-0'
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
						? cn(
								'tabs-underline-indicator pointer-events-none absolute left-0 bg-primary duration-180 ease-out motion-reduce:transition-none',
								placement === 'topbar' ? 'bottom-0' : '-bottom-px',
							)
						: cn(
								'tabs-sliding-indicator pointer-events-none absolute top-0 left-0 rounded-sm duration-180 ease-out motion-reduce:transition-none',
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
	...props
}: TabsPrimitive.Tab.Props & { readonly size?: 'default' | 'sm' }): ReactElement {
	return (
		<TabsPrimitive.Tab
			data-slot="tabs-trigger"
			className={cn(
				'gap-1.5 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:size-3.5 group-data-[layout=workbench]/tabs-list:min-w-0 group-data-[layout=workbench]/tabs-list:flex-auto group-data-[layout=workbench]/tabs-list:gap-1 group-data-[layout=workbench]/tabs-list:px-1.5 group-data-[layout=workbench]/tabs-list:[&_svg]:size-3 group-data-[underline-placement=page]/tabs-list:h-9 group-data-[underline-placement=topbar]/tabs-list:h-full group-data-[variant=underline]/tabs-list:rounded-none group-data-[variant=underline]/tabs-list:px-1',
				'relative z-10 inline-flex items-center justify-center rounded-sm text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-selected:text-foreground',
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
