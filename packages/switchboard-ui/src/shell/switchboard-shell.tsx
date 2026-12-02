import { cn } from 'cn';
import {
	CheckCircle2Icon,
	ChevronDownIcon,
	ChevronsUpDownIcon,
	CpuIcon,
	LayersIcon,
	LogOutIcon,
	MenuIcon,
	ShieldCheckIcon,
	UsersIcon,
} from 'lucide-react';
import { useState, type ReactElement, type ReactNode } from 'react';

import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet';

/** Canonical signed-in navigation destinations (E5). */
export type SwitchboardDestination =
	| 'approvals'
	| 'workspaces'
	| 'machines'
	| 'people'
	| 'security';

export interface SwitchboardShellAccount {
	readonly name: string;
	readonly email: string;
	readonly roleLabel: string;
}

export interface SwitchboardShellOrganization {
	readonly id: string;
	readonly name: string;
	readonly roleLabel?: string;
}

export interface SwitchboardShellProps {
	readonly organizationName: string;
	readonly activeOrganizationId?: string;
	readonly activeRoute: SwitchboardDestination;
	readonly pendingApprovalCount?: number;
	readonly account: SwitchboardShellAccount;
	/**
	 * Explicit viewport mode for demo simulation (`true` forces phone chrome, `false` forces desktop).
	 * Omit in live browser apps to use responsive CSS (`md:` breakpoint).
	 */
	readonly isPhone?: boolean;
	readonly wideContent?: boolean;
	/** Destinations this person may open (R4). Defaults to all five. */
	readonly visibleRoutes?: readonly SwitchboardDestination[];
	/** Optional live URLs per destination. When present, nav items render real `<a>` links. */
	readonly routeHrefs?: Partial<Readonly<Record<SwitchboardDestination, string>>>;
	/**
	 * Organizations the person can switch between. The organization header becomes a switcher
	 * menu only when both this and `onSelectOrganization` are supplied; otherwise it is a static
	 * label.
	 */
	readonly organizations?: readonly SwitchboardShellOrganization[];
	readonly switchingOrganization?: boolean;
	readonly onSelectOrganization?: (organizationId: string) => void;
	readonly onSelectRoute: (route: SwitchboardDestination) => void;
	readonly onOpenMobileNav?: () => void;
	readonly onSignOut: () => void;
	/** Optional banner rendered above main content (e.g., persisted org-switch refusal). */
	readonly banner?: ReactNode;
	readonly children?: ReactNode;
}

const NAV_ITEMS = [
	{ id: 'approvals', label: 'Approvals', icon: CheckCircle2Icon },
	{ id: 'workspaces', label: 'Workspaces', icon: LayersIcon },
	{ id: 'machines', label: 'Machines', icon: CpuIcon },
	{ id: 'people', label: 'People', icon: UsersIcon },
	{ id: 'security', label: 'Security', icon: ShieldCheckIcon },
] as const satisfies readonly {
	readonly id: SwitchboardDestination;
	readonly label: string;
	readonly icon: typeof CheckCircle2Icon;
}[];

function OrganizationHeaderLabel(props: { readonly organizationName: string }): ReactElement {
	return (
		<span className="flex min-w-0 items-center gap-2">
			<span className="sb-brand-mark grid size-5 shrink-0 place-items-center rounded text-xs font-extrabold text-primary-foreground">
				S
			</span>
			<span className="truncate">{props.organizationName}</span>
		</span>
	);
}

function OrganizationSwitcherMenu(props: {
	readonly organizationName: string;
	readonly activeOrganizationId?: string;
	readonly organizations: readonly SwitchboardShellOrganization[];
	readonly switching?: boolean;
	readonly onSelectOrganization: (organizationId: string) => void;
}): ReactElement {
	const activeValue =
		props.activeOrganizationId ??
		props.organizations.find((org) => org.name === props.organizationName)?.id ??
		props.organizations[0]?.id ??
		'';

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				variant="rail-select"
				aria-label="Switch organization"
				disabled={props.switching === true}
			>
				<OrganizationHeaderLabel organizationName={props.organizationName} />
				<ChevronDownIcon className="size-3.5 shrink-0 text-faint-foreground" aria-hidden="true" />
			</DropdownMenuTrigger>
			<DropdownMenuContent side="bottom" align="start">
				<DropdownMenuGroup>
					<DropdownMenuLabel>Switch organization</DropdownMenuLabel>
					<DropdownMenuRadioGroup
						value={activeValue}
						onValueChange={(nextId): void => {
							if (typeof nextId === 'string') {
								props.onSelectOrganization(nextId);
							}
						}}
					>
						{props.organizations.map((organization) => (
							<DropdownMenuRadioItem key={organization.id} value={organization.id}>
								<span className="truncate">{organization.name}</span>
								{organization.roleLabel !== undefined ? (
									<span className="ml-auto text-xs text-faint-foreground">
										{organization.roleLabel}
									</span>
								) : null}
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function ShellNavList(props: {
	readonly items: readonly (typeof NAV_ITEMS)[number][];
	readonly activeRoute: SwitchboardDestination;
	readonly pendingCount: number;
	readonly routeHrefs?: Partial<Readonly<Record<SwitchboardDestination, string>>>;
	readonly onSelectRoute: (route: SwitchboardDestination) => void;
	readonly onAfterSelect?: () => void;
}): ReactElement {
	return (
		<nav aria-label="Signed-in navigation" className="flex flex-col gap-0.5">
			{props.items.map((item) => {
				const Icon = item.icon;
				const isActive = props.activeRoute === item.id;
				const href = props.routeHrefs?.[item.id];
				const itemClass = cn(
					'flex items-center justify-between rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors',
					isActive
						? 'bg-accent text-foreground'
						: 'text-muted-foreground hover:bg-accent/45 hover:text-foreground',
				);
				const content = (
					<>
						<span className="flex items-center gap-2">
							<Icon className="size-4 shrink-0" aria-hidden="true" />
							<span>{item.label}</span>
						</span>
						{item.id === 'approvals' && props.pendingCount > 0 ? (
							<Badge variant="warning">{props.pendingCount}</Badge>
						) : null}
					</>
				);
				if (href !== undefined) {
					return (
						<a
							key={item.id}
							href={href}
							aria-current={isActive ? 'page' : undefined}
							className={itemClass}
							onClick={(): void => {
								props.onAfterSelect?.();
							}}
						>
							{content}
						</a>
					);
				}
				return (
					<button
						key={item.id}
						type="button"
						aria-current={isActive ? 'page' : undefined}
						onClick={(): void => {
							props.onSelectRoute(item.id);
							props.onAfterSelect?.();
						}}
						className={itemClass}
					>
						{content}
					</button>
				);
			})}
		</nav>
	);
}

export function SwitchboardShell(props: SwitchboardShellProps): ReactElement {
	const [internalMobileNavOpen, setInternalMobileNavOpen] = useState(false);
	const isExplicitPhone = props.isPhone === true;
	const isExplicitDesktop = props.isPhone === false;
	const isResponsive = props.isPhone === undefined;
	const pendingCount = props.pendingApprovalCount ?? 0;
	const activeLabel = NAV_ITEMS.find((item) => item.id === props.activeRoute)?.label ?? 'Approvals';
	const avatarInitial = props.account.name.trim().charAt(0).toUpperCase() || 'S';
	const visibleRoutes = props.visibleRoutes;
	const visibleNavItems =
		visibleRoutes === undefined
			? NAV_ITEMS
			: NAV_ITEMS.filter((item) => visibleRoutes.includes(item.id));
	const organizations = props.organizations;
	const onSelectOrganization = props.onSelectOrganization;
	const hasSwitcher = organizations !== undefined && onSelectOrganization !== undefined;

	const openMobileNav = (): void => {
		if (props.onOpenMobileNav !== undefined) {
			props.onOpenMobileNav();
		} else {
			setInternalMobileNavOpen(true);
		}
	};

	return (
		<div
			data-sb-frame="switchboard-shell"
			className={cn(
				'flex min-h-screen flex-1 bg-background',
				isExplicitPhone ? 'flex-col' : 'flex-col md:flex-row',
				isExplicitDesktop ? 'flex-row' : '',
			)}
		>
			{!isExplicitPhone ? (
				<aside
					aria-label="Primary navigation"
					className={cn(
						'sticky top-0 h-screen w-56 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border-subtle bg-rail px-2.5 py-3',
						isResponsive ? 'hidden md:flex' : 'flex',
					)}
				>
					{hasSwitcher ? (
						<OrganizationSwitcherMenu
							organizationName={props.organizationName}
							{...(props.activeOrganizationId === undefined
								? {}
								: { activeOrganizationId: props.activeOrganizationId })}
							organizations={organizations}
							{...(props.switchingOrganization === undefined
								? {}
								: { switching: props.switchingOrganization })}
							onSelectOrganization={onSelectOrganization}
						/>
					) : (
						<div className="flex items-center gap-2 rounded-md border border-border-subtle bg-card/40 px-2.5 py-1.5 text-sm font-medium text-foreground">
							<OrganizationHeaderLabel organizationName={props.organizationName} />
						</div>
					)}

					<div className="flex flex-col gap-1">
						<span className="px-2.5 text-xs font-semibold uppercase tracking-wider text-faint-foreground">
							Workspace
						</span>
						<ShellNavList
							items={visibleNavItems}
							activeRoute={props.activeRoute}
							pendingCount={pendingCount}
							{...(props.routeHrefs === undefined ? {} : { routeHrefs: props.routeHrefs })}
							onSelectRoute={props.onSelectRoute}
						/>
					</div>

					<div className="mt-auto border-t border-border-subtle pt-2.5">
						<DropdownMenu>
							<DropdownMenuTrigger variant="row" aria-label="Account menu">
								<span className="flex min-w-0 items-center gap-2">
									<span className="grid size-6 shrink-0 place-items-center rounded-full border border-border bg-elevated text-xs font-semibold text-foreground">
										{avatarInitial}
									</span>
									<span className="flex min-w-0 flex-col">
										<span className="truncate text-xs font-medium text-foreground">
											{props.account.name}
										</span>
										<span className="text-xs text-faint-foreground">{props.account.roleLabel}</span>
									</span>
								</span>
								<ChevronsUpDownIcon
									className="size-3.5 shrink-0 text-faint-foreground"
									aria-hidden="true"
								/>
							</DropdownMenuTrigger>
							<DropdownMenuContent side="top" align="start">
								<div className="px-2.5 py-1.5">
									<div className="text-xs font-semibold text-foreground">{props.account.name}</div>
									<div className="font-mono text-xs text-faint-foreground">
										{props.account.email}
									</div>
								</div>
								<DropdownMenuSeparator />
								{props.routeHrefs?.security !== undefined ? (
									<DropdownMenuItem render={<a href={props.routeHrefs.security} />}>
										<ShieldCheckIcon
											className="size-3.5 text-muted-foreground"
											aria-hidden="true"
										/>
										<span>Security &amp; Passkeys</span>
									</DropdownMenuItem>
								) : (
									<DropdownMenuItem
										onClick={(): void => {
											props.onSelectRoute('security');
										}}
									>
										<ShieldCheckIcon
											className="size-3.5 text-muted-foreground"
											aria-hidden="true"
										/>
										<span>Security &amp; Passkeys</span>
									</DropdownMenuItem>
								)}
								<DropdownMenuSeparator />
								<DropdownMenuItem variant="destructive" onClick={props.onSignOut}>
									<LogOutIcon className="size-3.5" aria-hidden="true" />
									<span>Sign out</span>
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</aside>
			) : null}

			<div className="flex min-w-0 flex-1 flex-col">
				<header className="flex h-13 items-center justify-between gap-3 border-b border-border-subtle bg-rail px-4 sm:px-5">
					<div className="flex min-w-0 items-center gap-2.5">
						{!isExplicitDesktop ? (
							<div className={isResponsive ? 'md:hidden' : ''}>
								<Button
									type="button"
									variant="secondary"
									size="sm"
									aria-label="Toggle navigation"
									onClick={openMobileNav}
								>
									<MenuIcon className="size-4" aria-hidden="true" />
									<span>Menu</span>
								</Button>
							</div>
						) : null}
						<span className="truncate text-sm font-semibold text-foreground">{activeLabel}</span>
					</div>
					<span className="truncate text-xs text-faint-foreground">{props.organizationName}</span>
				</header>

				<main
					className={cn(
						'mx-auto flex w-full min-w-0 flex-1 flex-col gap-5',
						props.wideContent === true ? 'max-w-7xl' : 'max-w-5xl',
						isExplicitPhone ? 'p-3.5' : 'px-4 py-5 sm:px-7 sm:py-6',
					)}
				>
					{props.banner}
					{props.children}
				</main>
			</div>

			{isResponsive && props.onOpenMobileNav === undefined ? (
				<Sheet open={internalMobileNavOpen} onOpenChange={setInternalMobileNavOpen}>
					<SheetContent side="left" aria-label="Sidebar">
						<div className="sr-only">
							<SheetHeader>
								<SheetTitle>Sidebar</SheetTitle>
								<SheetDescription>Switchboard navigation</SheetDescription>
							</SheetHeader>
						</div>
						{hasSwitcher ? (
							<OrganizationSwitcherMenu
								organizationName={props.organizationName}
								{...(props.activeOrganizationId === undefined
									? {}
									: { activeOrganizationId: props.activeOrganizationId })}
								organizations={organizations}
								{...(props.switchingOrganization === undefined
									? {}
									: { switching: props.switchingOrganization })}
								onSelectOrganization={(orgId): void => {
									setInternalMobileNavOpen(false);
									onSelectOrganization(orgId);
								}}
							/>
						) : null}
						<ShellNavList
							items={visibleNavItems}
							activeRoute={props.activeRoute}
							pendingCount={pendingCount}
							{...(props.routeHrefs === undefined ? {} : { routeHrefs: props.routeHrefs })}
							onSelectRoute={props.onSelectRoute}
							onAfterSelect={(): void => {
								setInternalMobileNavOpen(false);
							}}
						/>
						<div className="mt-auto border-t border-border-subtle pt-4">
							<div className="mb-3 px-1">
								<div className="text-xs font-semibold text-foreground">{props.account.name}</div>
								<div className="font-mono text-xs text-faint-foreground">{props.account.email}</div>
							</div>
							<div className="flex flex-col">
								<Button
									type="button"
									variant="destructive"
									size="sm"
									onClick={(): void => {
										setInternalMobileNavOpen(false);
										props.onSignOut();
									}}
								>
									<LogOutIcon className="size-3.5" aria-hidden="true" />
									<span>Sign out</span>
								</Button>
							</div>
						</div>
					</SheetContent>
				</Sheet>
			) : null}
		</div>
	);
}
