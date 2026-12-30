import { cn } from 'cn';
import {
	CircleCheckIcon,
	CommandIcon,
	LogOutIcon,
	MenuIcon,
	ShieldCheckIcon,
	SparklesIcon,
	XIcon,
} from 'lucide-react';
import {
	Suspense,
	useState,
	type MouseEvent,
	type ReactElement,
	type ReactNode,
	type RefObject,
} from 'react';
import { flushSync } from 'react-dom';

import { ChunkErrorBoundary, lazyChunk } from '../primitives/chunk-error-boundary';
import { ShortcutHint, type ShortcutKeyToken } from '../primitives/shortcut-hint';
import { BrandMark } from '../ui/brand-mark';
import { Button, buttonVariants } from '../ui/button';
import { IconTooltip } from '../ui/tooltip';
import { PhoneAgentFab, type ShellComposeState } from './phone-agent-fab';
import { PhoneBottomTabBar } from './phone-bottom-tab-bar';
import {
	isUnmodifiedPrimaryClick,
	partitionPhoneTabItems,
	resolveSecurityMenuItem,
	resolveShellNavItems,
	type ExtraNavDescriptor,
	type ResolvedShellNavItem,
} from './shell-navigation-items';
import {
	AccountAvatar,
	routePreloadEvents,
	OrganizationHeader,
	OrganizationMark,
	ShellIconRail,
	ShellNavList,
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

export type SwitchboardSecurityMenuItem =
	| { readonly kind: 'route'; readonly label?: string }
	| { readonly kind: 'document'; readonly href: string; readonly label?: string }
	| { readonly kind: 'hidden' };

export interface SwitchboardShellProps {
	readonly organizationName: string;
	readonly activeOrganizationId?: string;
	readonly activeRoute?: SwitchboardDestination | undefined;
	/** Defaults to a route with a handler, a document with a security URL, or hidden. */
	readonly securityMenuItem?: SwitchboardSecurityMenuItem | undefined;
	/** Approvals waiting on the person. Omit while nothing is known: no count shows, never 0. */
	readonly pendingApprovalCount?: number;
	/** More approvals may wait than were counted, so the count shows as `N+`. */
	readonly pendingApprovalCountIncomplete?: boolean;
	readonly account: SwitchboardShellAccount;
	/**
	 * Explicit viewport mode for demo simulation (`true` forces phone chrome, `false` forces desktop).
	 * Omit in live browser apps to use responsive CSS (desktop chrome from 640px).
	 */
	readonly isPhone?: boolean;
	/** Widens a single-column page's content column (default max-w-4xl) for tables and the like. */
	readonly wideContent?: boolean;
	/**
	 * Lets the page fill the whole main view edge to edge with no padding or maximum width (a
	 * multi-pane Workbench). Takes precedence over `wideContent`; single-column pages leave it off.
	 */
	readonly fullBleed?: boolean;
	/** Destinations this person may open (R4). Defaults to all five. */
	readonly visibleRoutes?: readonly SwitchboardDestination[];
	/** Optional live URLs per destination. When present, nav items render real `<a>` links. */
	readonly routeHrefs?: ShellRouteHrefs;
	/**
	 * Host destinations follow visible core routes. The built-in drawer includes extra items
	 * beyond the first five phone tabs. A custom drawer must include them too.
	 */
	readonly extraNavItems?: readonly ExtraNavDescriptor[];
	/**
	 * Organizations the person can switch between. The organization mark (and the phone drawer's
	 * organization header) becomes a switcher menu only when both this and `onSelectOrganization`
	 * are supplied; otherwise it is a static label.
	 */
	readonly organizations?: readonly SwitchboardShellOrganization[];
	readonly switchingOrganization?: boolean;
	readonly onSelectOrganization?: (organizationId: string) => void;
	readonly onSelectRoute?: ((route: SwitchboardDestination) => void) | undefined;
	/** Signals intent to load a destination's code without navigating. */
	readonly onPreloadRoute?: ((route: SwitchboardDestination) => void) | undefined;
	/** Opens a custom drawer that must render `extraNavItems` beyond the first five phone tabs. */
	readonly onOpenMobileNav?: () => void;
	/** Opens (or folds) the agent surface from the top bar (`⌘K` on desktop, the floating button on phone). */
	readonly onOpenCommandBar?: () => void;
	readonly onPrepareCommandBar?: (() => void) | undefined;
	readonly onSignOut: () => void;
	/** Optional banner rendered above main content (e.g., persisted org-switch refusal). */
	readonly banner?: ReactNode;
	/** View controls beside the desktop page title. */
	readonly topbarTitleSlot?: ReactNode;
	/** Page actions at the right end of the desktop top bar. */
	readonly topbarRightSlot?: ReactNode;
	/** The page's compact view switch in the phone top bar, before the page action. */
	readonly phoneTopbarViewSlot?: ReactNode;
	/** Phone page action at the right end of the top bar. */
	readonly phoneTopbarRightSlot?: ReactNode;
	/**
	 * The title of the agent's waiting draft. While the agent is folded, the desktop top bar shows a
	 * `Draft · <title>` chip left of `⌘K` that reopens it (Rule 2); absent or empty, no chip.
	 */
	readonly agentDraftLabel?: string;
	/** Reopens the agent on its draft from the top-bar chip; defaults to `onOpenCommandBar`. */
	readonly onReopenAgentDraft?: () => void;
	/** The agent surface while it sits in the pane: at the top of the main view, above the page. */
	readonly agentPaneSlot?: ReactNode;
	/**
	 * The agent surface while docked: from 1100px a 420px island in the frame's right column (a
	 * 48px strip when `agentDockFolded`); narrower, the surface places itself as an overlay drawer.
	 */
	readonly agentDockSlot?: ReactNode;
	readonly agentDockFolded?: boolean;
	/** The agent surface while floating; it positions itself over the page without blocking it. */
	readonly agentFloatingSlot?: ReactNode;
	/** Lights the `⌘K` trigger while the agent surface is open ("Agent open · Esc to fold"). */
	readonly agentOpen?: boolean;
	/** A thread, machine or other item is selected, so the phone `⌘K` button shows its dot. */
	readonly agentHasSelection?: boolean;
	/** The floating message composer, which the phone `⌘K` button makes room for. */
	readonly composeState?: ShellComposeState;
	/** The desktop `⌘K` trigger, where focus returns when the agent surface folds. */
	readonly commandTriggerRef?: RefObject<HTMLButtonElement | null>;
	readonly children?: ReactNode;
}

/** Which chrome the shell draws: phone or desktop when forced, otherwise by viewport width. */
type ShellChromeMode = 'phone' | 'desktop' | 'responsive';

function isPresentSlot(node: ReactNode): boolean {
	return node !== undefined && node !== null && node !== false;
}

const TOPBAR_CHIP_CLASS = 'topbar-chip';

/** `3`, or `3+` when more may wait. Nothing counted shows nothing, never `0` or `0+`. */
function pendingApprovalsLabel(
	props: Pick<SwitchboardShellProps, 'pendingApprovalCount' | 'pendingApprovalCountIncomplete'>,
): string | null {
	const count = props.pendingApprovalCount ?? 0;
	if (count <= 0) return null;
	return `${String(count)}${props.pendingApprovalCountIncomplete === true ? '+' : ''}`;
}

/** Amber `N approvals` chip opens Approvals from other pages while approvals wait (Rule 2). */
function PendingApprovalsChip(props: {
	readonly pendingLabel: string;
	readonly href?: string;
	readonly onSelectRoute?: SwitchboardShellProps['onSelectRoute'];
	readonly onPreloadRoute?: SwitchboardShellProps['onPreloadRoute'];
}): ReactElement | null {
	if (props.href === undefined && props.onSelectRoute === undefined) return null;
	const className = cn(
		TOPBAR_CHIP_CLASS,
		'sb-phone-hitbox min-w-0 border-warning-border bg-warning-tint text-warning',
	);
	const content = (
		<>
			<CircleCheckIcon className="size-topbar-chip-icon shrink-0" aria-hidden="true" />
			<span className="max-w-chip-label truncate">
				{props.pendingLabel}{' '}
				<span data-sb-compact-label="">
					{props.pendingLabel === '1' ? 'approval' : 'approvals'}
				</span>
			</span>
		</>
	);
	return (
		<IconTooltip label="Go to Approvals" side="bottom">
			{props.href !== undefined ? (
				<a
					href={props.href}
					data-sb-topbar-chip="approvals"
					{...routePreloadEvents(props.onPreloadRoute, 'approvals')}
					className={className}
					onClick={(event: MouseEvent<HTMLAnchorElement>): void => {
						if (props.onSelectRoute === undefined || !isUnmodifiedPrimaryClick(event)) return;
						event.preventDefault();
						props.onSelectRoute('approvals');
					}}
				>
					{content}
				</a>
			) : (
				<button
					type="button"
					data-sb-topbar-chip="approvals"
					{...routePreloadEvents(props.onPreloadRoute, 'approvals')}
					className={className}
					onClick={(): void => {
						props.onSelectRoute?.('approvals');
					}}
				>
					{content}
				</button>
			)}
		</IconTooltip>
	);
}

/** Agent `Draft · <title>` chip: shown only while a draft waits and the agent is folded (Rule 2). */
function AgentDraftChip(props: {
	readonly draftLabel: string;
	readonly onReopen: () => void;
}): ReactElement {
	return (
		<IconTooltip label="Reopen the draft (⌘K)" side="bottom">
			<button
				type="button"
				data-sb-topbar-chip="draft"
				className={cn(
					TOPBAR_CHIP_CLASS,
					'min-w-0 border-composer-border bg-composer-tint text-composer',
				)}
				onClick={(): void => flushSync(props.onReopen)}
			>
				<SparklesIcon className="size-topbar-chip-icon shrink-0 text-composer" aria-hidden="true" />
				<span
					data-sb-compact-label=""
					className="max-w-chip-label truncate"
				>{`Draft · ${props.draftLabel}`}</span>
			</button>
		</IconTooltip>
	);
}

const COMMAND_BAR_SHORTCUT: readonly ShortcutKeyToken[] = [
	{ kind: 'mod' },
	{ kind: 'key', label: 'K' },
];

/** The centred `⌘K` trigger: resting "Ask Switchboard…", lit "Agent open · Esc to fold" (Rule 7). */
function AgentCommandTrigger(props: {
	readonly agentOpen: boolean;
	readonly commandTriggerRef?: RefObject<HTMLButtonElement | null>;
	readonly onOpenCommandBar: () => void;
	readonly onPrepareCommandBar?: (() => void) | undefined;
}): ReactElement {
	const { agentOpen, commandTriggerRef, onOpenCommandBar } = props;
	return (
		<button
			ref={commandTriggerRef}
			type="button"
			data-sb-agent-trigger={agentOpen ? 'open' : 'resting'}
			aria-expanded={agentOpen}
			aria-keyshortcuts="Meta+K Control+K"
			className={cn(
				'topbar-command',
				agentOpen
					? 'border-wb-border-selected bg-primary-tint text-primary-text'
					: 'border-border-strong bg-input text-faint-foreground',
			)}
			onPointerDown={props.onPrepareCommandBar}
			onTouchStart={props.onPrepareCommandBar}
			onClick={(): void => flushSync(onOpenCommandBar)}
		>
			<span className="flex min-w-0 items-center gap-2">
				<CommandIcon className="size-4 shrink-0" aria-hidden="true" />
				<span data-sb-compact-label="" className="truncate">
					{agentOpen ? 'Agent open · Esc to fold' : 'Ask Switchboard…'}
				</span>
			</span>
			<ShortcutHint keys={COMMAND_BAR_SHORTCUT} variant="surface" accessibleText />
		</button>
	);
}

/**
 * When view controls and signals share the title cell, the right column takes only
 * the space its actions need. Compact labels stay accessible at narrow desktop widths.
 */
function DesktopTopBar(props: {
	readonly shell: SwitchboardShellProps;
	readonly activeLabel: string;
	readonly pendingLabel: string | null;
	readonly agentOpen: boolean;
	readonly responsive: boolean;
}): ReactElement {
	const { shell, agentOpen, pendingLabel } = props;
	const draftLabel = shell.agentDraftLabel ?? '';
	const reopenDraft = shell.onReopenAgentDraft ?? shell.onOpenCommandBar;
	const showsDraftChip = draftLabel.length > 0 && !agentOpen && reopenDraft !== undefined;
	const approvalsChipLabel = shell.activeRoute === 'approvals' ? null : pendingLabel;
	const approvalsHref = shell.routeHrefs?.approvals;
	return (
		<header
			data-sb-top-bar="desktop"
			className={cn(
				'relative z-30 h-topbar border-b border-wb-border bg-rail',
				props.responsive ? 'hidden sm:grid' : 'grid',
			)}
		>
			<div className="grid place-items-center">
				<OrganizationMark shell={shell} />
			</div>
			<div className="flex min-w-0 items-center">
				<div data-sb-topbar-heading="" className="flex min-w-0 items-center gap-3 pl-4">
					<span data-sb-page-title="" className="truncate text-sm font-semibold text-foreground">
						{props.activeLabel}
					</span>
					{isPresentSlot(shell.topbarTitleSlot) ? (
						<div data-sb-topbar-title-slot="" className="flex shrink-0 items-center">
							{shell.topbarTitleSlot}
						</div>
					) : null}
				</div>
				{approvalsChipLabel !== null || showsDraftChip ? (
					<div data-sb-topbar-signals="" className="ml-auto flex min-w-0 items-center gap-2 pr-3">
						{approvalsChipLabel !== null ? (
							<PendingApprovalsChip
								pendingLabel={approvalsChipLabel}
								{...(approvalsHref === undefined ? {} : { href: approvalsHref })}
								onSelectRoute={shell.onSelectRoute}
								onPreloadRoute={shell.onPreloadRoute}
							/>
						) : null}
						{showsDraftChip && reopenDraft !== undefined ? (
							<AgentDraftChip draftLabel={draftLabel} onReopen={reopenDraft} />
						) : null}
					</div>
				) : null}
			</div>
			<div className="min-w-0">
				{shell.onOpenCommandBar !== undefined ? (
					<AgentCommandTrigger
						agentOpen={agentOpen}
						{...(shell.commandTriggerRef === undefined
							? {}
							: { commandTriggerRef: shell.commandTriggerRef })}
						onPrepareCommandBar={shell.onPrepareCommandBar}
						onOpenCommandBar={shell.onOpenCommandBar}
					/>
				) : null}
			</div>
			<div
				data-sb-topbar-right=""
				className="mx-4 flex h-full items-center justify-self-end empty:m-0"
			>
				{shell.topbarRightSlot}
			</div>
		</header>
	);
}

/**
 * Phone top bar: the menu toggle and page title on the left; the page's view switch and its action
 * on the right. Waiting approvals show on the bottom tab bar, and `⌘K` floats above it.
 */
function PhoneTopBar(props: {
	readonly activeLabel: string;
	readonly overflowCount: number;
	readonly phoneTopbarViewSlot?: ReactNode;
	readonly phoneTopbarRightSlot?: ReactNode;
	readonly responsive: boolean;
	readonly onOpenMenu: () => void;
}): ReactElement {
	return (
		<header
			data-sb-top-bar="phone"
			className={cn(
				'sticky top-0 z-30 phone-top-bar-safe-area bg-rail',
				props.responsive ? 'sm:hidden' : '',
			)}
		>
			<div className="flex h-topbar items-center justify-between gap-2 border-b border-border-subtle px-3">
				<div className="flex min-w-0 items-center gap-1.5">
					<IconTooltip label="Menu" side="bottom">
						<button
							type="button"
							className={cn(
								buttonVariants({ variant: 'ghost', size: 'phone-control', phoneHitbox: true }),
							)}
							aria-label="Open menu"
							data-sb-phone-overflow-count={
								props.overflowCount > 0 ? String(props.overflowCount) : undefined
							}
							onClick={props.onOpenMenu}
						>
							<MenuIcon className="size-4" aria-hidden="true" />
						</button>
					</IconTooltip>
					<span data-sb-page-title="" className="truncate text-sm font-semibold text-foreground">
						{props.activeLabel}
					</span>
				</div>
				<div className="flex shrink-0 items-center gap-phone-hitbox-gap">
					{isPresentSlot(props.phoneTopbarViewSlot) ? (
						<div data-sb-phone-topbar-view="" className="flex shrink-0 items-center">
							{props.phoneTopbarViewSlot}
						</div>
					) : null}
					{props.phoneTopbarRightSlot}
				</div>
			</div>
		</header>
	);
}

function renderDrawerSecurityItem(
	shell: SwitchboardShellProps,
	closeDrawer: () => void,
): ReactElement | null {
	const resolved = resolveSecurityMenuItem(shell);
	if (resolved.kind === 'hidden') return null;
	const content = (
		<>
			<ShieldCheckIcon aria-hidden="true" />
			<span>{resolved.label ?? 'Security & Passkeys'}</span>
		</>
	);
	const className = buttonVariants({ variant: 'ghost', size: 'sm', align: 'start' });
	switch (resolved.kind) {
		case 'document':
			return (
				<a href={resolved.href} className={className} onClick={closeDrawer}>
					{content}
				</a>
			);
		case 'route': {
			const href = shell.routeHrefs?.security;
			const selectSecurity = (): void => {
				closeDrawer();
				shell.onSelectRoute?.('security');
			};
			return href === undefined ? (
				<Button
					type="button"
					variant="ghost"
					size="sm"
					align="start"
					{...routePreloadEvents(shell.onPreloadRoute, 'security')}
					onClick={selectSecurity}
				>
					{content}
				</Button>
			) : (
				<a
					href={href}
					{...routePreloadEvents(shell.onPreloadRoute, 'security')}
					className={className}
					onClick={(event: MouseEvent<HTMLAnchorElement>): void => {
						if (shell.onSelectRoute === undefined || !isUnmodifiedPrimaryClick(event)) return;
						event.preventDefault();
						selectSecurity();
					}}
				>
					{content}
				</a>
			);
		}
		default:
			return resolved satisfies never;
	}
}

/**
 * Phone slide-over drawer. Its header row has the top bar's height and border so both dividers
 * line up, and its outlined close button replaces the Sheet's floating `×`.
 */
interface PhoneNavDrawerProps {
	readonly shell: SwitchboardShellProps;
	readonly items: readonly ResolvedShellNavItem[];
	readonly pendingLabel: string | null;
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
}
const PhoneNavDrawer = lazyChunk<PhoneNavDrawerProps>(async () => {
	const sheet = await import('../ui/sheet');
	return {
		default: (props: PhoneNavDrawerProps): ReactElement => renderPhoneNavDrawer(props, sheet),
	};
});
function renderPhoneNavDrawer(
	props: PhoneNavDrawerProps,
	{
		Sheet,
		SheetClose,
		SheetContent,
		SheetDescription,
		SheetHeader,
		SheetTitle,
	}: typeof import('../ui/sheet'),
): ReactElement {
	const { shell } = props;
	const closeDrawer = (): void => {
		props.onOpenChange(false);
	};
	return (
		<Sheet open={props.open} onOpenChange={props.onOpenChange}>
			<SheetContent side="left" aria-label="Sidebar" showCloseButton={false} padding="flush">
				<div className="sr-only">
					<SheetHeader>
						<SheetTitle>Sidebar</SheetTitle>
						<SheetDescription>Switchboard navigation</SheetDescription>
					</SheetHeader>
				</div>
				<div data-sb-drawer-header="" className="phone-top-bar-safe-area shrink-0">
					<div className="flex h-topbar items-center justify-between border-b border-border-subtle px-4">
						<BrandMark />
						<SheetClose aria-label="Close menu" render={<Button variant="secondary" size="icon" />}>
							<XIcon aria-hidden="true" />
						</SheetClose>
					</div>
				</div>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
					<OrganizationHeader shell={shell} onAfterSelect={closeDrawer} />
					<ShellNavList
						items={props.items}
						pendingLabel={props.pendingLabel}
						onSelectRoute={shell.onSelectRoute}
						onPreloadRoute={shell.onPreloadRoute}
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
						{renderDrawerSecurityItem(shell, closeDrawer)}
						<Button
							type="button"
							variant="destructive-outline"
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

/**
 * The main view's padding and scrolling. From 640px it is the frame's scrolling column (or, full
 * bleed, an edge-to-edge unpadded pane) with only side padding, so a `sticky top-0` bar in the page
 * pins flush under the top bar; phone content ends above the fixed bottom tab bar.
 */
function mainViewClassName(mode: ShellChromeMode, fullBleed: boolean): string {
	switch (mode) {
		case 'phone':
			return fullBleed
				? 'phone-main-bottom-clearance px-0 pt-0'
				: 'phone-main-bottom-clearance px-3.5 pt-3.5';
		case 'desktop':
			return fullBleed ? 'h-full min-h-0 overflow-hidden p-0' : 'min-h-0 overflow-y-auto px-10';
		case 'responsive':
			return fullBleed
				? 'phone-main-bottom-clearance px-0 pt-0 sm:h-full sm:min-h-0 sm:overflow-hidden sm:p-0'
				: 'phone-main-bottom-clearance px-4 pt-5 sm:min-h-0 sm:overflow-y-auto sm:px-10 sm:pt-0 sm:pb-0';
	}
}

/** A simple page's top and bottom padding, inside the scrolling main view (from 640px). */
function mainColumnPaddingClassName(mode: ShellChromeMode, fullBleed: boolean): string {
	if (fullBleed) return '';
	switch (mode) {
		case 'phone':
			return '';
		case 'desktop':
			return 'pt-6 pb-20';
		case 'responsive':
			return 'sm:pt-6 sm:pb-20';
	}
}

export function SwitchboardShell(props: SwitchboardShellProps): ReactElement {
	// Mount on first use and keep the sheet mounted for its close animation and focus return.
	const [internalMobileNavOpen, setInternalMobileNavOpen] = useState<boolean | null>(null);
	const isExplicitPhone = props.isPhone === true;
	const isExplicitDesktop = props.isPhone === false;
	const chromeMode: ShellChromeMode = isExplicitPhone
		? 'phone'
		: isExplicitDesktop
			? 'desktop'
			: 'responsive';
	const isResponsive = chromeMode === 'responsive';
	const pendingLabel = pendingApprovalsLabel(props);
	const { items: visibleNavItems, activeLabel } = resolveShellNavItems(props);
	const { tabItems, overflowItems } = partitionPhoneTabItems(visibleNavItems);
	const ownsPhoneDrawer = !isExplicitDesktop && props.onOpenMobileNav === undefined;
	const agentOpen = props.agentOpen === true;
	const fullBleed = props.fullBleed === true;
	const composeState = props.composeState ?? 'closed';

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
			data-sb-shell-mode={chromeMode}
			data-sb-compose-open={composeState === 'open' ? 'true' : undefined}
			data-sb-compose-minimized={composeState === 'minimized' ? 'true' : undefined}
			// Only the phone column stretches in its parent: a flex basis of 0 would shrink the
			// desktop frame below its `100vh` height (theme.css) inside a `min-h-screen` parent.
			className={cn('w-full bg-background', chromeMode === 'phone' ? 'flex-1' : '')}
		>
			{!isExplicitDesktop ? (
				<PhoneTopBar
					activeLabel={activeLabel}
					overflowCount={overflowItems.length}
					phoneTopbarViewSlot={props.phoneTopbarViewSlot}
					phoneTopbarRightSlot={props.phoneTopbarRightSlot}
					responsive={isResponsive}
					onOpenMenu={openMobileNav}
				/>
			) : null}
			{!isExplicitPhone ? (
				<DesktopTopBar
					shell={props}
					activeLabel={activeLabel}
					pendingLabel={pendingLabel}
					agentOpen={agentOpen}
					responsive={isResponsive}
				/>
			) : null}
			{!isExplicitPhone ? (
				<ShellIconRail
					shell={props}
					items={visibleNavItems}
					pendingLabel={pendingLabel}
					responsive={isResponsive}
				/>
			) : null}

			<main
				data-sb-main=""
				className={cn('flex min-w-0 flex-1 flex-col', mainViewClassName(chromeMode, fullBleed))}
			>
				<div
					data-sb-main-column=""
					className={cn(
						'mx-auto flex w-full min-w-0 flex-col',
						fullBleed ? 'gap-0' : 'gap-5',
						mainColumnPaddingClassName(chromeMode, fullBleed),
						fullBleed
							? 'h-full min-h-0 max-w-none flex-1'
							: props.wideContent === true
								? 'max-w-7xl'
								: 'max-w-4xl',
					)}
				>
					{props.banner ? (
						<div data-sb-shell-banner="" className="contents">
							{props.banner}
						</div>
					) : null}
					{isPresentSlot(props.agentPaneSlot) ? (
						<div
							data-sb-agent-pane={fullBleed ? 'full-bleed' : ''}
							className={cn('min-w-0', fullBleed && 'mx-wb-gap mt-wb-gap shrink-0')}
						>
							{props.agentPaneSlot}
						</div>
					) : null}
					{props.children}
				</div>
			</main>

			{isPresentSlot(props.agentDockSlot) ? (
				<div
					data-sb-agent-dock={props.agentDockFolded === true ? 'folded' : 'open'}
					data-sb-workbench-active={
						fullBleed && (props.activeRoute === 'workspaces' || props.activeRoute === 'approvals')
							? 'true'
							: undefined
					}
				>
					{props.agentDockSlot}
				</div>
			) : null}

			{isPresentSlot(props.agentFloatingSlot) ? (
				<div data-sb-agent-floating-layer="" className="contents">
					{props.agentFloatingSlot}
				</div>
			) : null}

			{!isExplicitDesktop ? (
				<PhoneBottomTabBar
					tabItems={tabItems}
					pendingLabel={pendingLabel}
					responsive={isResponsive}
					onSelectRoute={props.onSelectRoute}
					onPreloadRoute={props.onPreloadRoute}
				/>
			) : null}

			{!isExplicitDesktop && props.onOpenCommandBar !== undefined ? (
				<PhoneAgentFab
					agentOpen={agentOpen}
					hasSelection={props.agentHasSelection === true}
					composeState={composeState}
					responsive={isResponsive}
					onOpenCommandBar={props.onOpenCommandBar}
					onPrepareCommandBar={props.onPrepareCommandBar}
				/>
			) : null}

			{ownsPhoneDrawer && internalMobileNavOpen !== null ? (
				<ChunkErrorBoundary
					onRetry={PhoneNavDrawer.retry}
					onClose={() => setInternalMobileNavOpen(null)}
				>
					<Suspense
						fallback={
							<span role="status" className="sr-only">
								Loading menu…
							</span>
						}
					>
						<PhoneNavDrawer
							shell={props}
							items={visibleNavItems}
							pendingLabel={pendingLabel}
							open={internalMobileNavOpen}
							onOpenChange={setInternalMobileNavOpen}
						/>
					</Suspense>
				</ChunkErrorBoundary>
			) : null}
		</div>
	);
}
