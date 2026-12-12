import { cn } from 'cn';
import {
	CheckCircle2Icon,
	ChevronsUpDownIcon,
	CommandIcon,
	CpuIcon,
	LayersIcon,
	LogOutIcon,
	MenuIcon,
	ShieldCheckIcon,
	UsersIcon,
	XIcon,
} from 'lucide-react';
import { useState, type ReactElement, type ReactNode, type RefObject } from 'react';

import { BrandMark } from '../ui/brand-mark';
import { Button, buttonVariants } from '../ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '../ui/sheet';
import { PhoneBottomTabBar } from './phone-bottom-tab-bar';
import {
	AccountAvatar,
	OrganizationHeader,
	ShellNavList,
	type ShellNavItem,
	type ShellRouteHrefs,
} from './shell-navigation-parts';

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
	/**
	 * Lets the page use the full content width with no maximum (a multi-pane Workbench). Takes
	 * precedence over `wideContent`; single-column pages leave it off.
	 */
	readonly fullBleed?: boolean;
	/** Destinations this person may open (R4). Defaults to all five. */
	readonly visibleRoutes?: readonly SwitchboardDestination[];
	/** Optional live URLs per destination. When present, nav items render real `<a>` links. */
	readonly routeHrefs?: ShellRouteHrefs;
	/**
	 * Organizations the person can switch between. The organization header becomes a switcher
	 * menu only when both this and `onSelectOrganization` are supplied; otherwise it is a static
	 * label.
	 */
	readonly organizations?: readonly SwitchboardShellOrganization[];
	readonly switchingOrganization?: boolean;
	readonly onSelectOrganization?: (organizationId: string) => void;
	readonly onSelectRoute: (route: SwitchboardDestination) => void;
	/** Replaces the built-in phone drawer (the demo owns its own). */
	readonly onOpenMobileNav?: () => void;
	/** Opens the page's Request Bar from the top bar (`⌘` on phone, `⌘K` on desktop). */
	readonly onOpenCommandBar?: () => void;
	readonly onSignOut: () => void;
	/** Optional banner rendered above main content (e.g., persisted org-switch refusal). */
	readonly banner?: ReactNode;
	/** The agent surface while it sits in the pane: at the top of the main view, above the page. */
	readonly agentPaneSlot?: ReactNode;
	/**
	 * The agent surface while docked: a right column from 1100px (a 48px strip when
	 * `agentDockFolded`); narrower, the surface places itself as an overlay drawer.
	 */
	readonly agentDockSlot?: ReactNode;
	readonly agentDockFolded?: boolean;
	/** The agent surface while floating; it positions itself over the page without blocking it. */
	readonly agentFloatingSlot?: ReactNode;
	/** Lights the `⌘K` trigger while the agent surface is open ("Agent open · Esc to fold"). */
	readonly agentOpen?: boolean;
	/** The desktop `⌘K` trigger, where focus returns when the agent surface folds. */
	readonly commandTriggerRef?: RefObject<HTMLButtonElement | null>;
	readonly children?: ReactNode;
}

function isPresentSlot(node: ReactNode): boolean {
	return node !== undefined && node !== null && node !== false;
}

const NAV_ITEMS = [
	{ id: 'approvals', label: 'Approvals', icon: CheckCircle2Icon },
	{ id: 'workspaces', label: 'Workspaces', icon: LayersIcon },
	{ id: 'machines', label: 'Machines', icon: CpuIcon },
	{ id: 'people', label: 'People', icon: UsersIcon },
	{ id: 'security', label: 'Security', icon: ShieldCheckIcon },
] as const satisfies readonly ShellNavItem[];

function DesktopSidebar(props: {
	readonly shell: SwitchboardShellProps;
	readonly items: readonly ShellNavItem[];
	readonly pendingCount: number;
	readonly responsive: boolean;
}): ReactElement {
	const { shell } = props;
	return (
		<aside
			aria-label="Primary navigation"
			className={cn(
				'sticky top-0 h-screen w-56 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border-subtle bg-rail px-2.5 py-3',
				props.responsive ? 'hidden md:flex' : 'flex',
			)}
		>
			<OrganizationHeader shell={shell} />

			<div className="flex flex-col gap-1">
				<span className="px-2.5 text-xs font-semibold uppercase tracking-wider text-faint-foreground">
					Workspace
				</span>
				<ShellNavList
					items={props.items}
					activeRoute={shell.activeRoute}
					pendingCount={props.pendingCount}
					{...(shell.routeHrefs === undefined ? {} : { routeHrefs: shell.routeHrefs })}
					onSelectRoute={shell.onSelectRoute}
				/>
			</div>

			<div className="mt-auto border-t border-border-subtle pt-2.5">
				<DropdownMenu>
					<DropdownMenuTrigger variant="row" aria-label="Account menu">
						<span className="flex min-w-0 items-center gap-2">
							<AccountAvatar accountName={shell.account.name} />
							<span className="flex min-w-0 flex-col">
								<span className="truncate text-xs font-medium text-foreground">
									{shell.account.name}
								</span>
								<span className="text-xs text-faint-foreground">{shell.account.roleLabel}</span>
							</span>
						</span>
						<ChevronsUpDownIcon
							className="size-3.5 shrink-0 text-faint-foreground"
							aria-hidden="true"
						/>
					</DropdownMenuTrigger>
					<DropdownMenuContent side="top" align="start">
						<div className="px-2.5 py-1.5">
							<div className="text-xs font-semibold text-foreground">{shell.account.name}</div>
							<div className="font-mono text-xs text-faint-foreground">{shell.account.email}</div>
						</div>
						<DropdownMenuSeparator />
						{shell.routeHrefs?.security !== undefined ? (
							<DropdownMenuItem render={<a href={shell.routeHrefs.security} />}>
								<ShieldCheckIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
								<span>Security &amp; Passkeys</span>
							</DropdownMenuItem>
						) : (
							<DropdownMenuItem
								onClick={(): void => {
									shell.onSelectRoute('security');
								}}
							>
								<ShieldCheckIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
								<span>Security &amp; Passkeys</span>
							</DropdownMenuItem>
						)}
						<DropdownMenuSeparator />
						<DropdownMenuItem variant="destructive" onClick={shell.onSignOut}>
							<LogOutIcon className="size-3.5" aria-hidden="true" />
							<span>Sign out</span>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</aside>
	);
}

/** Desktop utility bar: page title and organization live in the sidebar, so it carries only `⌘K`. */
function DesktopTopBar(props: {
	readonly responsive: boolean;
	readonly onOpenCommandBar?: () => void;
	readonly agentOpen?: boolean;
	readonly commandTriggerRef?: RefObject<HTMLButtonElement | null>;
}): ReactElement {
	const { agentOpen = false, commandTriggerRef, onOpenCommandBar, responsive } = props;
	return (
		<header
			data-sb-top-bar="desktop"
			className={cn(
				'h-13 items-center justify-end gap-2 border-b border-border-subtle bg-rail/60 px-6',
				responsive ? 'hidden md:flex' : 'flex',
			)}
		>
			{onOpenCommandBar !== undefined ? (
				<button
					ref={commandTriggerRef}
					type="button"
					data-slot="button"
					data-sb-agent-trigger={agentOpen ? 'open' : 'resting'}
					aria-expanded={agentOpen}
					aria-keyshortcuts="Meta+K Control+K"
					className={
						agentOpen
							? buttonVariants({ variant: 'default', size: 'sm' })
							: buttonVariants({ variant: 'secondary', size: 'sm' })
					}
					onClick={onOpenCommandBar}
				>
					<CommandIcon aria-hidden="true" />
					{agentOpen ? (
						<span>Agent open · Esc to fold</span>
					) : (
						<>
							<span>Filter or ask…</span>
							<kbd className="rounded border border-border-subtle bg-card px-1 font-mono text-xs text-faint-foreground">
								⌘K
							</kbd>
						</>
					)}
				</button>
			) : null}
		</header>
	);
}

/** Phone top bar: borderless menu toggle and page title on the left, `⌘` on the right. */
function PhoneTopBar(props: {
	readonly activeLabel: string;
	readonly responsive: boolean;
	readonly onOpenMenu: () => void;
	readonly onOpenCommandBar?: () => void;
	readonly agentOpen?: boolean;
}): ReactElement {
	const { activeLabel, agentOpen = false, onOpenCommandBar, onOpenMenu, responsive } = props;
	return (
		<header
			data-sb-top-bar="phone"
			className={cn(
				'flex h-13 items-center justify-between gap-2 border-b border-border-subtle bg-rail px-3',
				responsive ? 'md:hidden' : '',
			)}
		>
			<div className="flex min-w-0 items-center gap-1.5">
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label="Open menu"
					onClick={onOpenMenu}
				>
					<MenuIcon aria-hidden="true" />
				</Button>
				<span className="truncate text-sm font-semibold text-foreground">{activeLabel}</span>
			</div>
			{onOpenCommandBar !== undefined ? (
				<Button
					type="button"
					variant={agentOpen ? 'default' : 'secondary'}
					size="icon"
					data-sb-agent-trigger={agentOpen ? 'open' : 'resting'}
					aria-expanded={agentOpen}
					aria-label={agentOpen ? 'Agent open' : 'Open command bar'}
					onClick={onOpenCommandBar}
				>
					<CommandIcon aria-hidden="true" />
				</Button>
			) : null}
		</header>
	);
}

/**
 * Phone slide-over drawer. Its header row has the top bar's height and border so both dividers
 * line up, and its outlined close button replaces the Sheet's floating `×`.
 */
function PhoneNavDrawer(props: {
	readonly shell: SwitchboardShellProps;
	readonly items: readonly ShellNavItem[];
	readonly pendingCount: number;
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
}): ReactElement {
	const { shell } = props;
	const closeDrawer = (): void => {
		props.onOpenChange(false);
	};
	const securityHref = shell.routeHrefs?.security;
	return (
		<Sheet open={props.open} onOpenChange={props.onOpenChange}>
			<SheetContent side="left" aria-label="Sidebar" showCloseButton={false} padding="flush">
				<div className="sr-only">
					<SheetHeader>
						<SheetTitle>Sidebar</SheetTitle>
						<SheetDescription>Switchboard navigation</SheetDescription>
					</SheetHeader>
				</div>
				<div
					data-sb-drawer-header=""
					className="flex h-13 shrink-0 items-center justify-between border-b border-border-subtle px-4"
				>
					<BrandMark />
					<SheetClose aria-label="Close menu" render={<Button variant="secondary" size="icon" />}>
						<XIcon aria-hidden="true" />
					</SheetClose>
				</div>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
					<OrganizationHeader shell={shell} onAfterSelect={closeDrawer} />
					<ShellNavList
						items={props.items}
						activeRoute={shell.activeRoute}
						pendingCount={props.pendingCount}
						{...(shell.routeHrefs === undefined ? {} : { routeHrefs: shell.routeHrefs })}
						onSelectRoute={shell.onSelectRoute}
						onAfterSelect={closeDrawer}
					/>
					<div
						data-sb-drawer-account=""
						className="mt-auto flex flex-col gap-2 border-t border-border-subtle pt-3"
					>
						<div className="flex min-w-0 items-center gap-2.5 px-1">
							<AccountAvatar accountName={shell.account.name} />
							<div className="flex min-w-0 flex-col">
								<span className="truncate text-xs font-semibold text-foreground">
									{shell.account.name}
								</span>
								<span className="truncate font-mono text-xs text-faint-foreground">
									{shell.account.email}
								</span>
								<span className="text-xs text-faint-foreground">{shell.account.roleLabel}</span>
							</div>
						</div>
						{securityHref !== undefined ? (
							<a
								href={securityHref}
								className={buttonVariants({ variant: 'ghost', size: 'sm', align: 'start' })}
								onClick={closeDrawer}
							>
								<ShieldCheckIcon aria-hidden="true" />
								<span>Security &amp; Passkeys</span>
							</a>
						) : (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								align="start"
								onClick={(): void => {
									closeDrawer();
									shell.onSelectRoute('security');
								}}
							>
								<ShieldCheckIcon aria-hidden="true" />
								<span>Security &amp; Passkeys</span>
							</Button>
						)}
						<Button
							type="button"
							variant="destructive"
							size="sm"
							onClick={(): void => {
								closeDrawer();
								shell.onSignOut();
							}}
						>
							<LogOutIcon aria-hidden="true" />
							<span>Sign out</span>
						</Button>
					</div>
				</div>
			</SheetContent>
		</Sheet>
	);
}

export function SwitchboardShell(props: SwitchboardShellProps): ReactElement {
	const [internalMobileNavOpen, setInternalMobileNavOpen] = useState(false);
	const isExplicitPhone = props.isPhone === true;
	const isExplicitDesktop = props.isPhone === false;
	const isResponsive = props.isPhone === undefined;
	const pendingCount = props.pendingApprovalCount ?? 0;
	const activeLabel = NAV_ITEMS.find((item) => item.id === props.activeRoute)?.label ?? 'Approvals';
	const visibleRoutes = props.visibleRoutes;
	const visibleNavItems =
		visibleRoutes === undefined
			? NAV_ITEMS
			: NAV_ITEMS.filter((item) => visibleRoutes.includes(item.id));
	const ownsPhoneDrawer = !isExplicitDesktop && props.onOpenMobileNav === undefined;
	const agentOpen = props.agentOpen === true;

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
				<DesktopSidebar
					shell={props}
					items={visibleNavItems}
					pendingCount={pendingCount}
					responsive={isResponsive}
				/>
			) : null}

			<div className="flex min-w-0 flex-1 flex-col">
				{!isExplicitDesktop ? (
					<PhoneTopBar
						activeLabel={activeLabel}
						responsive={isResponsive}
						onOpenMenu={openMobileNav}
						agentOpen={agentOpen}
						{...(props.onOpenCommandBar === undefined
							? {}
							: { onOpenCommandBar: props.onOpenCommandBar })}
					/>
				) : null}
				{!isExplicitPhone ? (
					<DesktopTopBar
						responsive={isResponsive}
						agentOpen={agentOpen}
						{...(props.commandTriggerRef === undefined
							? {}
							: { commandTriggerRef: props.commandTriggerRef })}
						{...(props.onOpenCommandBar === undefined
							? {}
							: { onOpenCommandBar: props.onOpenCommandBar })}
					/>
				) : null}

				<main
					className={cn(
						'mx-auto flex w-full min-w-0 flex-1 flex-col gap-5',
						props.fullBleed === true
							? 'max-w-none'
							: props.wideContent === true
								? 'max-w-7xl'
								: 'max-w-5xl',
						// Phone content ends above the fixed bottom tab bar and the home indicator.
						isExplicitPhone
							? 'phone-main-bottom-clearance px-3.5 pt-3.5'
							: isExplicitDesktop
								? 'px-4 py-5 sm:px-7 sm:py-6'
								: 'phone-main-bottom-clearance px-4 pt-5 sm:px-7 sm:pt-6 md:pb-6',
					)}
				>
					{props.banner}
					{isPresentSlot(props.agentPaneSlot) ? (
						<div data-sb-agent-pane="" className="min-w-0">
							{props.agentPaneSlot}
						</div>
					) : null}
					{props.children}
				</main>
			</div>

			{isPresentSlot(props.agentDockSlot) ? (
				<div data-sb-agent-dock={props.agentDockFolded === true ? 'folded' : 'open'}>
					{props.agentDockSlot}
				</div>
			) : null}

			{isPresentSlot(props.agentFloatingSlot) ? (
				<div data-sb-agent-floating-layer="">{props.agentFloatingSlot}</div>
			) : null}

			{!isExplicitDesktop ? (
				<PhoneBottomTabBar
					items={visibleNavItems}
					activeRoute={props.activeRoute}
					pendingCount={pendingCount}
					responsive={isResponsive}
					{...(props.routeHrefs === undefined ? {} : { routeHrefs: props.routeHrefs })}
					onSelectRoute={props.onSelectRoute}
				/>
			) : null}

			{ownsPhoneDrawer ? (
				<PhoneNavDrawer
					shell={props}
					items={visibleNavItems}
					pendingCount={pendingCount}
					open={internalMobileNavOpen}
					onOpenChange={setInternalMobileNavOpen}
				/>
			) : null}
		</div>
	);
}
