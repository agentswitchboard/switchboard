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
	grid: 'w-full grid-cols-2',
	inline: 'w-auto grid-flow-col grid-cols-none',
	fit: 'w-fit shrink-0 grid-cols-2',
	workbench: 'w-full min-w-0 grid-cols-3 gap-0.5 rounded-lg border-wb-border bg-wb-input p-0.5',
} as const;

export function TabsList({
	className,
	children,
	layout = 'grid',
	...props
}: TabsPrimitive.List.Props & {
	/**
	 * `grid`: two equal full-width columns. `inline`: shrinks to its tabs, one column per tab, so
	 * any number of tabs sits in a row. `fit`: two equal columns sized to the wider tab, never
	 * shrunk by a flex row (for example beside a page title). `workbench` gives the recessed
	 * list segment bar three equal columns.
	 */
	readonly layout?: keyof typeof tabsListLayoutClasses;
}): ReactElement {
	return (
		<TabsPrimitive.List
			data-slot="tabs-list"
			className={cn(
				'relative isolate grid gap-1 rounded-md border border-border bg-input p-1',
				tabsListLayoutClasses[layout],
				className,
			)}
			{...props}
		>
			{children}
			<TabsPrimitive.Indicator
				data-slot="tabs-indicator"
				className={cn(
					'tabs-sliding-indicator pointer-events-none absolute top-0 left-0 rounded-sm duration-180 ease-out motion-reduce:transition-none',
					layout === 'workbench' ? 'bg-wb-raised' : 'bg-control-active',
				)}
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
				'relative z-10 inline-flex items-center justify-center rounded-sm text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-selected:text-foreground',
				size === 'sm' ? 'h-7 px-2' : 'h-8 px-3',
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
