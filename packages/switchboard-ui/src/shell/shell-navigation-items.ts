import {
	CircleCheckIcon,
	CompassIcon,
	CpuIcon,
	ExternalLinkIcon,
	FolderIcon,
	LayersIcon,
	PlugIcon,
	ShieldIcon,
	SparklesIcon,
	TerminalIcon,
	UsersIcon,
	WrenchIcon,
	type LucideIcon,
} from 'lucide-react';

import type {
	SwitchboardDestination,
	SwitchboardSecurityMenuItem,
	SwitchboardShellProps,
} from './switchboard-shell';

export const MAX_PHONE_TAB_COLUMNS = 5;

export interface PrimaryClickEventLike {
	readonly defaultPrevented: boolean;
	readonly button: number;
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
	readonly shiftKey: boolean;
	readonly altKey: boolean;
	readonly currentTarget?: EventTarget | null;
}

export function isUnmodifiedPrimaryClick(event: PrimaryClickEventLike): boolean {
	if (
		event.defaultPrevented ||
		event.button !== 0 ||
		event.metaKey ||
		event.ctrlKey ||
		event.shiftKey ||
		event.altKey
	) {
		return false;
	}
	const target =
		typeof HTMLAnchorElement !== 'undefined' && event.currentTarget instanceof HTMLAnchorElement
			? event.currentTarget.target.trim().toLowerCase()
			: '';
	return target === '' || target === '_self';
}

export type ExtraNavIcon =
	| 'compass'
	| 'folder'
	| 'plug'
	| 'sparkles'
	| 'terminal'
	| 'wrench'
	| 'external-link';

interface ExtraNavDescriptorBase {
	readonly id: string;
	readonly label: string;
	readonly href: string;
	readonly active?: boolean;
	readonly icon?: ExtraNavIcon;
}

export type ExtraNavDescriptor =
	| (ExtraNavDescriptorBase & {
			readonly kind: 'spa';
			readonly onSelect: (id: string, href: string) => void;
	  })
	| (ExtraNavDescriptorBase & { readonly kind: 'document' });

interface CoreNavItem {
	readonly id: SwitchboardDestination;
	readonly label: string;
	readonly icon: LucideIcon;
}

const CORE_NAV_ITEMS: readonly CoreNavItem[] = [
	{ id: 'approvals', label: 'Approvals', icon: CircleCheckIcon },
	{ id: 'workspaces', label: 'Workspaces', icon: LayersIcon },
	{ id: 'machines', label: 'Machines', icon: CpuIcon },
	{ id: 'people', label: 'People', icon: UsersIcon },
	{ id: 'security', label: 'Security', icon: ShieldIcon },
];

interface ResolvedExtraNavItemBase {
	readonly id: string;
	readonly label: string;
	readonly href: string;
	readonly icon: LucideIcon;
	readonly isActive: boolean;
}

export type ResolvedShellNavItem =
	| (CoreNavItem & { readonly kind: 'core'; readonly href?: string; readonly isActive: boolean })
	| (ResolvedExtraNavItemBase & {
			readonly kind: 'extra-spa';
			readonly onSelect: (id: string, href: string) => void;
	  })
	| (ResolvedExtraNavItemBase & { readonly kind: 'extra-document' });

function resolveExtraNavIcon(icon: ExtraNavIcon): LucideIcon {
	switch (icon) {
		case 'compass':
			return CompassIcon;
		case 'folder':
			return FolderIcon;
		case 'plug':
			return PlugIcon;
		case 'sparkles':
			return SparklesIcon;
		case 'terminal':
			return TerminalIcon;
		case 'wrench':
			return WrenchIcon;
		case 'external-link':
			return ExternalLinkIcon;
		default:
			return icon satisfies never;
	}
}

function resolveExtraNavItem(item: ExtraNavDescriptor, isActive: boolean): ResolvedShellNavItem {
	const { id, label, href } = item;
	switch (item.kind) {
		case 'spa':
			return {
				kind: 'extra-spa',
				id,
				label,
				href,
				isActive,
				icon: resolveExtraNavIcon(item.icon ?? 'compass'),
				onSelect: item.onSelect,
			};
		case 'document':
			return {
				kind: 'extra-document',
				id,
				label,
				href,
				isActive,
				icon: resolveExtraNavIcon(item.icon ?? 'external-link'),
			};
		default:
			return item satisfies never;
	}
}

/** Resolve selection once so the title, rail, tabs and drawer agree even when a route is hidden. */
export function resolveShellNavItems(
	props: Pick<
		SwitchboardShellProps,
		'activeRoute' | 'visibleRoutes' | 'routeHrefs' | 'extraNavItems'
	>,
): {
	readonly items: readonly ResolvedShellNavItem[];
	readonly activeLabel: string;
} {
	const visibleCore = CORE_NAV_ITEMS.filter(
		(item: CoreNavItem): boolean => props.visibleRoutes?.includes(item.id) ?? true,
	);
	const seenIds = new Set<string>(visibleCore.map((item: CoreNavItem): string => item.id));
	const extras: ResolvedShellNavItem[] = [];
	let activeExtra: ExtraNavDescriptor | undefined;
	for (const item of props.extraNavItems ?? []) {
		if (item.id.trim().length === 0 || seenIds.has(item.id)) continue;
		seenIds.add(item.id);
		const isActive = activeExtra === undefined && item.active === true;
		if (isActive) activeExtra = item;
		extras.push(resolveExtraNavItem(item, isActive));
	}

	const coreItems: ResolvedShellNavItem[] = [];
	for (const item of visibleCore) {
		const href = props.routeHrefs?.[item.id];
		coreItems.push({
			kind: 'core',
			id: item.id,
			label: item.label,
			icon: item.icon,
			...(href === undefined ? {} : { href }),
			isActive: activeExtra === undefined && props.activeRoute === item.id,
		});
	}
	const activeCore = CORE_NAV_ITEMS.find(
		(item: CoreNavItem): boolean => item.id === props.activeRoute,
	);
	const items = coreItems.concat(extras);
	return {
		items,
		activeLabel: activeExtra?.label ?? activeCore?.label ?? items[0]?.label ?? 'Switchboard',
	};
}

export function resolveSecurityMenuItem(shell: SwitchboardShellProps): SwitchboardSecurityMenuItem {
	if (shell.securityMenuItem !== undefined) return shell.securityMenuItem;
	if (shell.onSelectRoute !== undefined) return { kind: 'route' };
	const href = shell.routeHrefs?.security;
	return href === undefined ? { kind: 'hidden' } : { kind: 'document', href };
}

export function partitionPhoneTabItems(items: readonly ResolvedShellNavItem[]): {
	readonly tabItems: readonly ResolvedShellNavItem[];
	readonly overflowItems: readonly ResolvedShellNavItem[];
} {
	return {
		tabItems: items.slice(0, MAX_PHONE_TAB_COLUMNS),
		overflowItems: items.slice(MAX_PHONE_TAB_COLUMNS),
	};
}
