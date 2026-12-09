import { cn } from 'cn';
import { ChevronDownIcon, type LucideIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Badge } from '../ui/badge';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import type {
	SwitchboardDestination,
	SwitchboardShellOrganization,
	SwitchboardShellProps,
} from './switchboard-shell';

/** One signed-in destination as the sidebar, phone drawer and phone tab bar show it. */
export interface ShellNavItem {
	readonly id: SwitchboardDestination;
	readonly label: string;
	readonly icon: LucideIcon;
}

export type ShellRouteHrefs = Partial<Readonly<Record<SwitchboardDestination, string>>>;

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

/** Circular initials avatar shared by the desktop account menu and the phone drawer footer. */
export function AccountAvatar(props: { readonly accountName: string }): ReactElement {
	return (
		<span
			data-sb-account-avatar=""
			className="grid size-7 shrink-0 place-items-center rounded-full border border-border bg-elevated text-xs font-semibold text-foreground"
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

/** Vertical destination list shared by the desktop sidebar and the phone drawer. */
export function ShellNavList(props: {
	readonly items: readonly ShellNavItem[];
	readonly activeRoute: SwitchboardDestination;
	readonly pendingCount: number;
	readonly routeHrefs?: ShellRouteHrefs;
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
