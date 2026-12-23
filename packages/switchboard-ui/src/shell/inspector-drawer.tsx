import type { ReactElement, ReactNode } from 'react';

import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '../ui/drawer';

export default function InspectorDrawer({
	tier,
	inspectorLabel,
	changeInspectorOpen,
	hasDockOverride,
	sheetContent,
}: {
	readonly tier: 'phone' | 'medium';
	readonly inspectorLabel: string;
	readonly changeInspectorOpen: (open: boolean) => void;
	readonly hasDockOverride: boolean;
	readonly sheetContent: ReactNode;
}): ReactElement {
	return (
		<Drawer
			direction={tier === 'phone' ? 'bottom' : 'right'}
			open
			onOpenChange={changeInspectorOpen}
		>
			<DrawerContent>
				<DrawerHeader>
					<DrawerTitle>{inspectorLabel}</DrawerTitle>
				</DrawerHeader>
				<div
					data-wb-surface={tier === 'medium' && hasDockOverride ? 'dock-override' : 'inspector'}
					className="flex min-h-0 flex-1 flex-col overflow-y-auto"
				>
					{sheetContent}
				</div>
			</DrawerContent>
		</Drawer>
	);
}
