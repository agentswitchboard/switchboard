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
import type { ReactElement, ReactNode } from 'react';

import type { SwitchboardDestination } from '../catalog/switchboard-catalog';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '../ui/dropdown-menu';

export interface SwitchboardShellAccount {
	readonly name: string;
	readonly email: string;
	readonly roleLabel: string;
}

export interface SwitchboardShellOrganization {
	readonly id: string;
	readonly name: string;
}

export interface SwitchboardShellProps {
	readonly organizationName: string;
	readonly activeRoute: SwitchboardDestination;
	readonly pendingApprovalCount?: number;
	readonly account: SwitchboardShellAccount;
	readonly isPhone?: boolean;
	readonly wideContent?: boolean;
	/** Destinations this person may open (R4). Defaults to all five. */
	readonly visibleRoutes?: readonly SwitchboardDestination[];
	/**
	 * Organizations the person can switch between. The organization header becomes a switcher
	 * menu only when both this and `onSelectOrganization` are supplied; otherwise it is a static
	 * label.
	 */
	readonly organizations?: readonly SwitchboardShellOrganization[];
	readonly onSelectOrganization?: (organizationId: string) => void;
	readonly onSelectRoute: (route: SwitchboardDestination) => void;
	readonly onOpenMobileNav?: () => void;
	readonly onSignOut: () => void;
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

export function SwitchboardShell(props: SwitchboardShellProps): ReactElement {
	const isPhone = props.isPhone === true;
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

	return (
		<div className={cn('flex min-h-full flex-1 bg-background', isPhone ? 'flex-col' : 'flex-row')}>
			{!isPhone ? (
				<aside
					aria-label="Primary navigation"
					className="sticky top-0 flex h-screen w-56 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border-subtle bg-rail px-2.5 py-3"
				>
					{organizations !== undefined && onSelectOrganization !== undefined ? (
						<DropdownMenu>
							<DropdownMenuTrigger variant="rail-select" aria-label="Switch organization">
								<OrganizationHeaderLabel organizationName={props.organizationName} />
								<ChevronDownIcon className="size-3.5 shrink-0 text-faint-foreground" />
							</DropdownMenuTrigger>
							<DropdownMenuContent side="bottom" align="start">
								{organizations.map((organization) => (
									<DropdownMenuItem
										key={organization.id}
										onClick={(): void => {
											onSelectOrganization(organization.id);
										}}
									>
										<span className="truncate">{organization.name}</span>
									</DropdownMenuItem>
								))}
							</DropdownMenuContent>
						</DropdownMenu>
					) : (
						<div className="flex items-center gap-2 rounded-md border border-border-subtle bg-card/40 px-2.5 py-1.5 text-sm font-medium text-foreground">
							<OrganizationHeaderLabel organizationName={props.organizationName} />
						</div>
					)}

					<div className="flex flex-col gap-1">
						<span className="px-2.5 text-xs font-semibold uppercase tracking-wider text-faint-foreground">
							Workspace
						</span>
						<nav className="flex flex-col gap-0.5">
							{visibleNavItems.map((item) => {
								const Icon = item.icon;
								const isActive = props.activeRoute === item.id;
								return (
									<button
										key={item.id}
										type="button"
										aria-current={isActive ? 'page' : undefined}
										onClick={(): void => {
											props.onSelectRoute(item.id);
										}}
										className={cn(
											'flex items-center justify-between rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors',
											isActive
												? 'bg-accent text-foreground'
												: 'text-muted-foreground hover:bg-accent/45 hover:text-foreground',
										)}
									>
										<span className="flex items-center gap-2">
											<Icon className="size-4" />
											<span>{item.label}</span>
										</span>
										{item.id === 'approvals' && pendingCount > 0 ? (
											<Badge variant="warning">{pendingCount}</Badge>
										) : null}
									</button>
								);
							})}
						</nav>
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
								<ChevronsUpDownIcon className="size-3.5 shrink-0 text-faint-foreground" />
							</DropdownMenuTrigger>
							<DropdownMenuContent side="top" align="start">
								<div className="px-2.5 py-1.5">
									<div className="text-xs font-semibold text-foreground">{props.account.name}</div>
									<div className="font-mono text-xs text-faint-foreground">
										{props.account.email}
									</div>
								</div>
								<DropdownMenuSeparator />
								<DropdownMenuItem
									onClick={(): void => {
										props.onSelectRoute('security');
									}}
								>
									<ShieldCheckIcon className="size-3.5 text-muted-foreground" />
									<span>Security &amp; Passkeys</span>
								</DropdownMenuItem>
								<DropdownMenuSeparator />
								<DropdownMenuItem variant="destructive" onClick={props.onSignOut}>
									<LogOutIcon className="size-3.5" />
									<span>Sign out</span>
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</aside>
			) : null}

			<div className="flex min-w-0 flex-1 flex-col">
				<header className="flex h-13 items-center justify-between gap-3 border-b border-border-subtle bg-rail px-5">
					<div className="flex items-center gap-2.5">
						{isPhone && props.onOpenMobileNav !== undefined ? (
							<Button type="button" variant="secondary" size="sm" onClick={props.onOpenMobileNav}>
								<MenuIcon className="size-4" />
								<span>Menu</span>
							</Button>
						) : null}
						<span className="text-sm font-semibold text-foreground">{activeLabel}</span>
					</div>
					<span className="text-xs text-faint-foreground">{props.organizationName}</span>
				</header>

				<main
					className={cn(
						'mx-auto flex w-full flex-1 flex-col gap-5',
						props.wideContent === true ? 'max-w-7xl' : 'max-w-5xl',
						isPhone ? 'p-3.5' : 'px-7 py-6',
					)}
				>
					{props.children}
				</main>
			</div>
		</div>
	);
}
