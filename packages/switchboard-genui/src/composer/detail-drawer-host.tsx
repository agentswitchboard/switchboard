import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import {
	Drawer,
	DrawerBody,
	DrawerContent,
	DrawerDescription,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
	useResponsiveDrawerDirection,
	type DrawerSize,
	type DrawerContentProps,
} from '@agent-collaboration/switchboard-ui/ui/drawer';
import { ShieldCheckIcon, Trash2Icon, XIcon } from 'lucide-react';
import { useState, type ReactElement, type ReactNode } from 'react';

export interface DetailDrawerEscalateAction {
	readonly label: string;
	readonly destructive?: boolean;
	readonly onEscalate: () => void;
}

export interface DetailDrawerHostProps<TItem> {
	readonly activeItem: TItem | null;
	readonly getTitle: (item: TItem) => string;
	readonly getDescription?: (item: TItem) => string | null;
	readonly getSize?: (item: TItem) => DrawerSize;
	readonly renderBody: (item: TItem) => ReactNode;
	readonly renderFooter?: (item: TItem) => ReactNode;
	readonly getEscalateAction?: (item: TItem) => DetailDrawerEscalateAction | null;
	readonly finalFocus?: DrawerContentProps['finalFocus'];
	readonly onClose: () => void;
}

/**
 * Max-1 responsive DetailDrawer host built on Base UI `Drawer` (D1 + D2).
 * Always mounts at most one drawer in the DOM; opening a new item replaces the active drawer
 * rather than stacking nested drawers. Optional escalation closes the drawer and hands off
 * into the caller's trusted proposal / destructive confirmation flow.
 */
export function DetailDrawerHost<TItem>({
	activeItem: currentItem,
	finalFocus,
	getTitle,
	getDescription,
	getSize,
	renderBody,
	renderFooter,
	getEscalateAction,
	onClose,
}: DetailDrawerHostProps<TItem>): ReactElement {
	const direction = useResponsiveDrawerDirection();
	const isOpen = currentItem !== null;
	// Keep the popup and its focus manager alive until Base UI completes the exit transition.
	const [lastItem, setLastItem] = useState<TItem | null>(() => currentItem);
	if (currentItem !== null && currentItem !== lastItem) setLastItem(() => currentItem);
	const activeItem = currentItem ?? lastItem;
	const title = activeItem === null ? '' : getTitle(activeItem);
	const description = activeItem === null ? null : (getDescription?.(activeItem) ?? null);
	const size: DrawerSize = activeItem === null ? 'md' : (getSize?.(activeItem) ?? 'md');
	const escalateAction = activeItem === null ? null : (getEscalateAction?.(activeItem) ?? null);
	const customFooter = activeItem === null ? null : (renderFooter?.(activeItem) ?? null);

	return (
		<Drawer
			open={isOpen}
			onOpenChangeComplete={(open) => {
				if (!open) setLastItem(null);
			}}
			direction={direction}
			onOpenChange={(nextOpen): void => {
				if (!nextOpen) {
					onClose();
				}
			}}
		>
			{activeItem === null ? null : (
				<DrawerContent finalFocus={finalFocus} size={size} data-sb-view="detail-drawer">
					<DrawerHeader>
						<DrawerTitle>{title}</DrawerTitle>
						{description !== null && description.trim().length > 0 ? (
							<DrawerDescription>{description}</DrawerDescription>
						) : null}
					</DrawerHeader>
					<DrawerBody>{renderBody(activeItem)}</DrawerBody>
					{customFooter !== null || escalateAction !== null ? (
						<DrawerFooter>
							{customFooter}
							{escalateAction !== null ? (
								<>
									<Button type="button" variant="outline" size="sm" onClick={onClose}>
										<XIcon className="size-3.5" aria-hidden="true" />
										<span>Close</span>
									</Button>
									<Button
										type="button"
										variant={escalateAction.destructive === true ? 'destructive' : 'default'}
										size="sm"
										onClick={(): void => {
											onClose();
											escalateAction.onEscalate();
										}}
									>
										{escalateAction.destructive === true ? (
											<Trash2Icon className="size-3.5" aria-hidden="true" />
										) : (
											<ShieldCheckIcon className="size-3.5" aria-hidden="true" />
										)}
										<span>{escalateAction.label}</span>
									</Button>
								</>
							) : null}
						</DrawerFooter>
					) : null}
				</DrawerContent>
			)}
		</Drawer>
	);
}
