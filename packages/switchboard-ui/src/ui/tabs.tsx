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

export function TabsList({ className, ...props }: TabsPrimitive.List.Props): ReactElement {
	return (
		<TabsPrimitive.List
			data-slot="tabs-list"
			className={cn(
				'grid w-full grid-cols-2 gap-1 rounded-md border border-border bg-input p-1',
				className,
			)}
			{...props}
		/>
	);
}

export function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props): ReactElement {
	return (
		<TabsPrimitive.Tab
			data-slot="tabs-trigger"
			className={cn(
				'inline-flex h-8 items-center justify-center rounded-sm px-3 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-selected:bg-control-active aria-selected:text-foreground data-active:bg-control-active data-active:text-foreground',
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
