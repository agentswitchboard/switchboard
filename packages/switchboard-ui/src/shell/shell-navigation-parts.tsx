import { cn } from 'cn';
import { ChevronDownIcon, LogOutIcon, ShieldIcon } from 'lucide-react';
import type { DOMAttributes, MouseEvent, ReactElement } from 'react';

import { Badge } from '../ui/badge';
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
} from '../ui/deferred-dropdown-menu';
import { IconTooltip } from '../ui/tooltip';
import {
	isUnmodifiedPrimaryClick,
	MAX_PHONE_TAB_COLUMNS,
	resolveSecurityMenuItem,
	type ResolvedShellNavItem,
} from './shell-navigation-items';
import type {
	SwitchboardDestination,
	SwitchboardShellOrganization,
	SwitchboardShellProps,
} from './switchboard-shell';

export type ShellRouteHrefs = Partial<Readonly<Record<SwitchboardDestination, string>>>;

interface ShellNavActions {
	readonly onSelectRoute?: SwitchboardShellProps['onSelectRoute'];
	readonly onPreloadRoute?: SwitchboardShellProps['onPreloadRoute'];
	readonly onAfterSelect?: () => void;
}

export function routePreloadEvents(
	onPreload: SwitchboardShellProps['onPreloadRoute'],
	route: SwitchboardDestination | undefined,
): Pick<DOMAttributes<HTMLElement>, 'onPointerEnter' | 'onFocus' | 'onTouchStart'> {
	if (!onPreload || !route) return {};
	const prepare = (): void => onPreload(route);
	return { onPointerEnter: prepare, onFocus: prepare, onTouchStart: prepare };
}

/** Document links keep browser navigation even when the drawer closes. */
export function handleShellNavClick(
	event: MouseEvent<HTMLAnchorElement>,
	item: ResolvedShellNavItem,
	actions: ShellNavActions,
): void {
	if (item.kind !== 'extra-document' && !isUnmodifiedPrimaryClick(event)) return;
	switch (item.kind) {
		case 'core':
			if (actions.onSelectRoute !== undefined) {
				event.preventDefault();
				actions.onSelectRoute(item.id);
			}
			break;
		case 'extra-spa':
			event.preventDefault();
			item.onSelect(item.id, item.href);
			break;
		case 'extra-document':
			break;
		default:
			return item satisfies never;
	}
	actions.onAfterSelect?.();
}

/** One or two uppercase initials from the account name (`shravan.sunder` -> `SS`), else `S`. */
function accountInitials(accountName: string): string {
	const initials = accountName
		.trim()
		.split(/[^\p{L}\p{N}]+/u)
		.filter((part) => part.length > 0)
		.slice(0, 2)
		.map((part) => part.charAt(0).toUpperCase())
		.join('');
	return initials.length > 0 ? initials : 'S';
}

/**
 * Circular initials avatar: `rail` (26px) at the foot of the desktop icon rail, `default` in the
 * phone drawer footer.
 */
export function AccountAvatar(props: {
	readonly accountName: string;
	readonly size?: 'default' | 'rail';
}): ReactElement {
	return (
		<span
			data-sb-account-avatar=""
			className={cn(
				'grid shrink-0 place-items-center rounded-full border border-border text-xs font-semibold text-foreground',
				props.size === 'rail' ? 'size-rail-avatar bg-card' : 'size-7 bg-elevated',
			)}
		>
			{accountInitials(props.accountName)}
		</span>
	);
}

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

/** The organization switcher's choices: one radio item per organization, the active one ticked. */
function OrganizationSwitcherItems(props: {
	readonly organizationName: string;
	readonly activeOrganizationId?: string;
	readonly organizations: readonly SwitchboardShellOrganization[];
	readonly onSelectOrganization: (organizationId: string) => void;
}): ReactElement {
	const activeValue =
		props.activeOrganizationId ??
		props.organizations.find((org) => org.name === props.organizationName)?.id ??
		props.organizations[0]?.id ??
		'';

	return (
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
	);
}

function OrganizationSwitcherMenu(props: {
	readonly organizationName: string;
	readonly activeOrganizationId?: string;
	readonly organizations: readonly SwitchboardShellOrganization[];
	readonly switching?: boolean;
	readonly onSelectOrganization: (organizationId: string) => void;
}): ReactElement {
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
				<OrganizationSwitcherItems
					organizationName={props.organizationName}
					{...(props.activeOrganizationId === undefined
						? {}
						: { activeOrganizationId: props.activeOrganizationId })}
					organizations={props.organizations}
					onSelectOrganization={props.onSelectOrganization}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** The 24px `S` badge the top bar shows over the rail. */
function OrganizationMarkBadge(): ReactElement {
	return (
		<span
			aria-hidden="true"
			className="grid size-org-mark place-items-center rounded-sm bg-primary-solid text-xs font-bold text-primary-solid-foreground"
		>
			S
		</span>
	);
}

/**
 * The desktop top bar's organization mark (Rule 3), centred over the rail: the organization
 * switcher menu when the person can switch, otherwise a static mark. Either way its designed
 * tooltip names the organization.
 */
export function OrganizationMark(props: { readonly shell: SwitchboardShellProps }): ReactElement {
	const { shell } = props;
	const organizations = shell.organizations;
	const onSelectOrganization = shell.onSelectOrganization;
	if (organizations === undefined || onSelectOrganization === undefined) {
		return (
			<IconTooltip label={shell.organizationName} side="bottom">
				<span
					role="img"
					aria-label={shell.organizationName}
					data-sb-org-mark=""
					className="grid place-items-center"
				>
					<OrganizationMarkBadge />
				</span>
			</IconTooltip>
		);
	}
	return (
		<DropdownMenu>
			<IconTooltip label={shell.organizationName} side="bottom">
				<DropdownMenuTrigger
					aria-label="Switch organization"
					data-sb-org-mark=""
					disabled={shell.switchingOrganization === true}
					variant="rail-icon"
				>
					<OrganizationMarkBadge />
					{/* The active organization in words, in the page text; the mark stays a badge. */}
					<span className="sr-only">{shell.organizationName}</span>
				</DropdownMenuTrigger>
			</IconTooltip>
			<DropdownMenuContent side="bottom" align="start">
				<OrganizationSwitcherItems
					organizationName={shell.organizationName}
					{...(shell.activeOrganizationId === undefined
						? {}
						: { activeOrganizationId: shell.activeOrganizationId })}
					organizations={organizations}
					onSelectOrganization={onSelectOrganization}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function renderAccountSecurityItem(shell: SwitchboardShellProps): ReactElement | null {
	const resolved = resolveSecurityMenuItem(shell);
	if (resolved.kind === 'hidden') return null;
	const content = (
		<>
			<ShieldIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
			<span>{resolved.label ?? 'Security & Passkeys'}</span>
		</>
	);
	switch (resolved.kind) {
		case 'document':
			return <DropdownMenuItem render={<a href={resolved.href} />}>{content}</DropdownMenuItem>;
		case 'route': {
			const href = shell.routeHrefs?.security;
			return href === undefined ? (
				<DropdownMenuItem
					{...routePreloadEvents(shell.onPreloadRoute, 'security')}
					onClick={(): void => shell.onSelectRoute?.('security')}
				>
					{content}
				</DropdownMenuItem>
			) : (
				<DropdownMenuItem
					render={<a href={href} />}
					{...routePreloadEvents(shell.onPreloadRoute, 'security')}
					onClick={(event: MouseEvent<HTMLElement>): void => {
						if (shell.onSelectRoute === undefined || !isUnmodifiedPrimaryClick(event)) return;
						event.preventDefault();
						shell.onSelectRoute('security');
					}}
				>
					{content}
				</DropdownMenuItem>
			);
		}
		default:
			return resolved satisfies never;
	}
}

/** The account menu's items: who is signed in, Security & Passkeys, and Sign out. */
function AccountMenuItems(props: { readonly shell: SwitchboardShellProps }): ReactElement {
	const { shell } = props;
	const securityItem = renderAccountSecurityItem(shell);
	return (
		<>
			<div className="px-2.5 py-1.5">
				<div className="text-xs font-semibold text-foreground">{shell.account.name}</div>
				<div className="font-mono text-xs text-faint-foreground">{shell.account.email}</div>
			</div>
			<DropdownMenuSeparator />
			{securityItem}
			{securityItem === null ? null : <DropdownMenuSeparator />}
			<DropdownMenuItem variant="destructive" onClick={shell.onSignOut}>
				<LogOutIcon className="size-3.5" aria-hidden="true" />
				<span>Sign out</span>
			</DropdownMenuItem>
		</>
	);
}

/** One 36px rail destination: its icon, the active bar (CSS), and the amber dot on Approvals. */
function ShellRailItem(props: {
	readonly item: ResolvedShellNavItem;
	readonly showsPendingDot: boolean;
	readonly onSelectRoute?: SwitchboardShellProps['onSelectRoute'];
	readonly onPreloadRoute?: SwitchboardShellProps['onPreloadRoute'];
}): ReactElement {
	const { item } = props;
	const { isActive } = item;
	const Icon = item.icon;
	const itemClass = cn(
		'relative grid size-rail-item place-items-center rounded-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
		isActive
			? 'bg-elevated text-foreground'
			: 'text-muted-foreground hover:bg-accent hover:text-foreground',
	);
	const content = (
		<>
			<Icon className="size-rail-icon" aria-hidden="true" />
			{/* The destination in words, for screen readers and page text; the rail stays icon-only. */}
			<span className="sr-only">{item.label}</span>
			{props.showsPendingDot ? (
				<span
					aria-hidden="true"
					data-sb-rail-badge=""
					className="absolute top-1 right-1 size-rail-badge rounded-full bg-warning"
				/>
			) : null}
		</>
	);
	return (
		<IconTooltip label={item.label} side="right">
			{item.kind !== 'core' || item.href !== undefined ? (
				<a
					href={item.href}
					data-sb-extra-nav-item={item.kind === 'core' ? undefined : item.id}
					onClick={(event: MouseEvent<HTMLAnchorElement>): void =>
						handleShellNavClick(event, item, props)
					}
					aria-label={item.label}
					aria-current={isActive ? 'page' : undefined}
					data-sb-rail-item={item.id}
					className={itemClass}
					{...routePreloadEvents(props.onPreloadRoute, item.kind === 'core' ? item.id : undefined)}
				>
					{content}
				</a>
			) : (
				<button
					type="button"
					aria-label={item.label}
					aria-current={isActive ? 'page' : undefined}
					data-sb-rail-item={item.id}
					className={itemClass}
					{...routePreloadEvents(props.onPreloadRoute, item.kind === 'core' ? item.id : undefined)}
					onClick={(): void => {
						props.onSelectRoute?.(item.id);
					}}
				>
					{content}
				</button>
			)}
		</IconTooltip>
	);
}

/**
 * The desktop 56px icon rail (Rule 3): one 36px icon per destination with a designed tooltip, the
 * active destination lit with a 3px blue bar on the rail's edge, an amber dot on Approvals while
 * something waits, and the account avatar (opening the account menu) at the foot. The
 * destinations alone form the `Signed-in navigation` landmark (as in the phone drawer); the
 * account menu sits outside it.
 */
export function ShellIconRail(props: {
	readonly shell: SwitchboardShellProps;
	readonly items: readonly ResolvedShellNavItem[];
	/** The waiting approvals as shown (`3`, `3+`); null shows nothing. */
	readonly pendingLabel: string | null;
	readonly responsive: boolean;
}): ReactElement {
	const { shell } = props;
	return (
		<aside
			data-sb-rail=""
			className={cn(
				'w-rail-compact flex-col items-center gap-1 border-r border-wb-border bg-rail py-3.5',
				props.responsive ? 'hidden sm:flex' : 'flex',
			)}
		>
			<nav
				aria-label="Signed-in navigation"
				className="flex min-h-0 w-full flex-col items-center gap-1 overflow-y-auto"
			>
				{props.items.map((item: ResolvedShellNavItem): ReactElement => (
					<ShellRailItem
						key={item.id}
						item={item}
						showsPendingDot={
							item.kind === 'core' && item.id === 'approvals' && props.pendingLabel !== null
						}
						onSelectRoute={shell.onSelectRoute}
						onPreloadRoute={shell.onPreloadRoute}
					/>
				))}
			</nav>
			<div className="mt-auto">
				<DropdownMenu>
					<IconTooltip label={`${shell.account.name} · ${shell.account.roleLabel}`} side="right">
						<DropdownMenuTrigger aria-label="Account menu" variant="rail-avatar">
							<AccountAvatar accountName={shell.account.name} size="rail" />
						</DropdownMenuTrigger>
					</IconTooltip>
					<DropdownMenuContent side="right" align="end">
						<AccountMenuItems shell={shell} />
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</aside>
	);
}

/** The organization switcher when the person can switch, otherwise a static organization label. */
export function OrganizationHeader(props: {
	readonly shell: SwitchboardShellProps;
	readonly onAfterSelect?: () => void;
}): ReactElement {
	const { shell } = props;
	const organizations = shell.organizations;
	const onSelectOrganization = shell.onSelectOrganization;
	if (organizations === undefined || onSelectOrganization === undefined) {
		return (
			<div className="flex items-center gap-2 rounded-md border border-border-subtle bg-card/40 px-2.5 py-1.5 text-sm font-medium text-foreground">
				<OrganizationHeaderLabel organizationName={shell.organizationName} />
			</div>
		);
	}
	return (
		<OrganizationSwitcherMenu
			organizationName={shell.organizationName}
			{...(shell.activeOrganizationId === undefined
				? {}
				: { activeOrganizationId: shell.activeOrganizationId })}
			organizations={organizations}
			{...(shell.switchingOrganization === undefined
				? {}
				: { switching: shell.switchingOrganization })}
			onSelectOrganization={(organizationId): void => {
				props.onAfterSelect?.();
				onSelectOrganization(organizationId);
			}}
		/>
	);
}

/** The drawer lists every destination, including those beyond the bottom bar. */
export function ShellNavList(
	props: ShellNavActions & {
		readonly items: readonly ResolvedShellNavItem[];
		readonly pendingLabel: string | null;
	},
): ReactElement {
	return (
		<nav aria-label="Signed-in navigation" className="flex flex-col gap-0.5">
			{props.items.map((item: ResolvedShellNavItem, index: number): ReactElement => {
				const Icon = item.icon;
				const { isActive } = item;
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
						{item.kind === 'core' && item.id === 'approvals' && props.pendingLabel !== null ? (
							<Badge variant="warning">{props.pendingLabel}</Badge>
						) : null}
					</>
				);
				if (item.kind !== 'core' || item.href !== undefined) {
					return (
						<a
							key={item.id}
							href={item.href}
							data-sb-extra-nav-item={item.kind === 'core' ? undefined : item.id}
							data-sb-nav-overflow={index >= MAX_PHONE_TAB_COLUMNS ? 'true' : undefined}
							aria-current={isActive ? 'page' : undefined}
							className={itemClass}
							{...routePreloadEvents(
								props.onPreloadRoute,
								item.kind === 'core' ? item.id : undefined,
							)}
							onClick={(event: MouseEvent<HTMLAnchorElement>): void =>
								handleShellNavClick(event, item, props)
							}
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
							props.onSelectRoute?.(item.id);
							props.onAfterSelect?.();
						}}
						className={itemClass}
						{...routePreloadEvents(
							props.onPreloadRoute,
							item.kind === 'core' ? item.id : undefined,
						)}
					>
						{content}
					</button>
				);
			})}
		</nav>
	);
}
