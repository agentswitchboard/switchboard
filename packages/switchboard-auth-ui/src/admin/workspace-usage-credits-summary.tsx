import { isUnmodifiedPrimaryClick } from '@agent-collaboration/switchboard-ui/shell';
import { Alert } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button, buttonVariants } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Select } from '@agent-collaboration/switchboard-ui/ui/select';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import {
	Table,
	TableBody,
	TableRow,
	TableCell,
	TableHead,
	TableHeader,
} from '@agent-collaboration/switchboard-ui/ui/table';
import type { MouseEvent, ReactElement, ReactNode } from 'react';

import { formatCountdownMs } from '../shared/harness-countdown';
import { HARNESS_DISPLAY_LABELS } from '../shared/harness-labels';
import { LoadMoreFooter, type LoadMorePaginationProps } from './load-more-pagination';
import type { WorkspaceHarnessUsageSummary } from './workspace-harnesses-schema';
import { WorkspaceMembershipCell, WorkspaceViewerRole } from './workspace-membership-cell';
import type { WorkspaceMembershipStatus } from './workspace-membership-schema';

export interface WorkspaceUsageCreditsSummaryProps {
	readonly machinesHref?: string | undefined;
	readonly onOpenMachines?: (() => void) | undefined;
	readonly view:
		| { readonly kind: 'loading' }
		| { readonly kind: 'unavailable'; readonly message: string }
		| { readonly kind: 'ready'; readonly summary: WorkspaceHarnessUsageSummary };
}

function UsageCounts({ view }: WorkspaceUsageCreditsSummaryProps): ReactElement {
	switch (view.kind) {
		case 'loading':
			return (
				<div role="status" aria-label="Loading workspace usage" aria-busy="true">
					<Skeleton size="sm" />
				</div>
			);
		case 'unavailable':
			return <Alert variant="warning">{view.message}</Alert>;
		case 'ready': {
			const { summary } = view;
			if (summary.totalProfiles === 0)
				return (
					<p className="text-xs text-muted-foreground">
						No harness accounts linked to this workspace yet.
					</p>
				);
			return (
				<>
					<div className="flex flex-wrap items-center gap-2">
						<Badge variant="positive">Usable {summary.usableProfiles}</Badge>
						<Badge>Blocked {summary.blockedProfiles}</Badge>
						<Badge variant={summary.creditsBlockedProfiles > 0 ? 'warning' : 'neutral'}>
							Credits blocked {summary.creditsBlockedProfiles}
						</Badge>
						{summary.earliestResetAtMs !== undefined ? (
							<Badge>
								Earliest reset ·{' '}
								{formatCountdownMs(
									summary.earliestResetAtMs === null
										? null
										: (summary.timeUntilEarliestResetMs ?? null),
								)}
							</Badge>
						) : null}
						{summary.floorProtectedProfiles !== undefined ? (
							<Badge>Floor protected · {summary.floorProtectedProfiles}</Badge>
						) : null}
						<Badge>Personal {summary.personalProfiles}</Badge>
						<Badge variant="info">Org commercial {summary.orgCommercialProfiles}</Badge>
					</div>
					<div className="flex flex-wrap gap-2">
						{summary.harnesses.map(
							({
								harness,
								usableCount,
								totalCount,
								creditsBlockedCount,
							}: WorkspaceHarnessUsageSummary['harnesses'][number]): ReactElement => (
								<Badge
									key={harness}

									variant={creditsBlockedCount > 0 ? 'warning' : 'neutral'}
								>
									<span className="whitespace-normal">{`${HARNESS_DISPLAY_LABELS[harness]} ${usableCount}/${totalCount}${creditsBlockedCount > 0 ? ' · credits blocked' : ''}`}</span>
								</Badge>
							),
						)}
					</div>
				</>
			);
		}
		default:
			return view satisfies never;
	}
}
export function WorkspaceUsageCreditsSummary(
	props: WorkspaceUsageCreditsSummaryProps,
): ReactElement {
	return (
		<Card padding="md">
			<section aria-label="Usage and credits" className="flex min-w-0 flex-col gap-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 className="text-sm font-semibold text-foreground">Usage &amp; credits</h2>
					{props.machinesHref ? (
						<a
							href={props.machinesHref}
							className={buttonVariants({ variant: 'secondary', size: 'xs' })}
							onClick={(event: MouseEvent<HTMLAnchorElement>): void => {
								if (!props.onOpenMachines || !isUnmodifiedPrimaryClick(event)) return;
								event.preventDefault();
								props.onOpenMachines();
							}}
						>
							Manage on Machines
						</a>
					) : props.onOpenMachines ? (
						<Button type="button" size="xs" variant="secondary" onClick={props.onOpenMachines}>
							Manage on Machines
						</Button>
					) : null}
				</div>
				<UsageCounts {...props} />
			</section>
		</Card>
	);
}

export interface WorkspaceListItem {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly status: string;
}
export interface WorkspaceOverviewProps {
	readonly workspaces: readonly WorkspaceListItem[];
	/** On-demand pagination for Active Workspaces. Omit when all workspaces are loaded. */
	readonly workspacesPagination?: LoadMorePaginationProps | undefined;
	/** Viewer membership keyed by workspace ID; when provided, the role and access columns are shown. */
	readonly membershipStatus?: Readonly<Record<string, WorkspaceMembershipStatus>>;
	/** Opens the members sheet for a joined workspace. */
	readonly onOpenMembers?: (workspaceId: string) => void;
	/** Org Owner explicit, audited self-join of an unjoined workspace (R6). */
	readonly onJoinWorkspaceAsOwner?: (workspaceId: string) => void;
	/** Workspace whose Owner self-join is in flight; its Join button is disabled. */
	readonly joiningWorkspaceId?: string | null;
	readonly selectedWorkspaceId?: string | undefined;
	readonly setSelectedWorkspaceId?: ((workspaceId: string) => void) | undefined;
	readonly extensionsUnavailableMessage?: string | undefined;
	readonly extensionsLoading?: boolean | undefined;
	readonly harnessUsageSummary?: WorkspaceUsageCreditsSummaryProps | undefined;
}
const WORKSPACE_LOADING_CELLS = ['sm', 'md', 'sm', 'badge'] as const;
const WORKSPACE_WITH_MEMBERSHIP_LOADING_CELLS = ['sm', 'sm', 'badge', 'badge'] as const;

export function TableLoadingRows(props: {
	readonly label: string;
	readonly cells: readonly ('sm' | 'md' | 'badge')[];
	readonly secondColumnClass?: string;
	readonly colSpan?: number;
}): ReactElement {
	return (
		<>
			{[0, 1].map((row) => (
				<TableRow
					key={row}
					{...(row === 0 ? { 'aria-busy': true, 'aria-label': props.label } : {})}
				>
					{props.cells.map((size, index) => (
						<TableCell
							key={index}
							colSpan={props.colSpan}
							className={index === 1 ? props.secondColumnClass : undefined}
						>
							<Skeleton size={size} />
						</TableCell>
					))}
				</TableRow>
			))}
		</>
	);
}

export function tableHeading(label: ReactNode): ReactElement {
	return (
		<div className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground">
			{label}
		</div>
	);
}

function workspaceStatus(status: string): ReactElement {
	return (
		<Badge variant="positive" dot data-workspace-status="">
			{status}
		</Badge>
	);
}

export function WorkspaceOverview({
	overview: props,
	renderCopyId,
}: {
	readonly overview: WorkspaceOverviewProps & {
		readonly isPhone?: boolean;
		readonly loading?: boolean;
	};
	readonly renderCopyId: (id: string, placement: 'workspace') => ReactElement;
}): ReactElement {
	const { workspaces, workspacesPagination, isPhone, loading } = props;
	const showMembership = props.membershipStatus !== undefined;
	const hasMoreWorkspaces = loading !== true && workspacesPagination?.hasMore === true;
	const desktopColumnClass = isPhone === true ? 'hidden' : 'hidden sm:table-cell';
	return (
		<>
			<Card padding="flush">
				{tableHeading(
					<>
						Active Workspaces ({workspaces.length}
						{hasMoreWorkspaces ? '+' : null})
					</>,
				)}
				<Table id="workspaces" aria-label="Workspaces">
					<TableHeader>
						<TableRow>
							<TableHead>{showMembership ? 'Workspace' : 'Name'}</TableHead>
							{showMembership ? (
								<>
									<TableHead className={desktopColumnClass}>ID</TableHead>
									<TableHead aria-label="Your role">
										{isPhone === true ? (
											'Role'
										) : (
											<>
												<span className="sm:hidden">Role</span>
												<span className="hidden sm:inline">Your role</span>
											</>
										)}
									</TableHead>
									<TableHead className="text-right">Access</TableHead>
								</>
							) : (
								<>
									<TableHead>Description</TableHead>
									<TableHead>ID</TableHead>
									<TableHead>Status</TableHead>
								</>
							)}
						</TableRow>
					</TableHeader>
					<TableBody>
						{loading === true ? (
							<TableLoadingRows
								label="Loading workspaces"
								{...(showMembership ? { secondColumnClass: desktopColumnClass } : {})}
								cells={
									showMembership ? WORKSPACE_WITH_MEMBERSHIP_LOADING_CELLS : WORKSPACE_LOADING_CELLS
								}
							/>
						) : workspaces.length === 0 ? (
							<TableRow>
								<TableCell colSpan={4} tone="muted">
									{hasMoreWorkspaces ? 'No workspaces on this page.' : 'No active workspaces yet.'}
								</TableCell>
							</TableRow>
						) : (
							workspaces.map((ws) => (
								<TableRow key={ws.id} data-workspace-row={ws.id}>
									<TableCell weight="semibold">
										<span data-workspace-name="" className="block wrap-anywhere">
											{ws.name}
										</span>
										{showMembership ? (
											<div className={isPhone === true ? undefined : 'sm:hidden'}>
												{renderCopyId(ws.id, 'workspace')}
											</div>
										) : null}
										{showMembership && isPhone !== true ? (
											<div className="mt-1 hidden flex-wrap items-center gap-2 font-normal sm:flex">
												{workspaceStatus(ws.status)}
												<span className="text-xs wrap-anywhere text-muted-foreground">
													{ws.description}
												</span>
											</div>
										) : null}
									</TableCell>
									{showMembership ? (
										<>
											<TableCell className={desktopColumnClass}>
												{renderCopyId(ws.id, 'workspace')}
											</TableCell>
											<TableCell data-workspace-role="">
												<WorkspaceViewerRole status={props.membershipStatus?.[ws.id]} />
											</TableCell>
											<TableCell className="text-right">
												<WorkspaceMembershipCell
													workspaceId={ws.id}
													workspaceName={ws.name}
													status={props.membershipStatus?.[ws.id]}
													joining={props.joiningWorkspaceId === ws.id}
													onOpenMembers={props.onOpenMembers}
													onJoinWorkspaceAsOwner={props.onJoinWorkspaceAsOwner}
												/>
											</TableCell>
										</>
									) : (
										<>
											<TableCell tone="muted">{ws.description}</TableCell>
											<TableCell>{renderCopyId(ws.id, 'workspace')}</TableCell>
											<TableCell>{workspaceStatus(ws.status)}</TableCell>
										</>
									)}
								</TableRow>
							))
						)}
					</TableBody>
				</Table>
				{hasMoreWorkspaces ? (
					<div className="border-t border-border-subtle px-4 py-3">
						<LoadMoreFooter
							pagination={workspacesPagination}
							idleLabel="Load more workspaces"
							loadingLabel="Loading more workspaces…"
							placement="workspaces"
						/>
					</div>
				) : null}
			</Card>
			{props.setSelectedWorkspaceId && workspaces.length > 1 && props.selectedWorkspaceId ? (
				<label className="flex flex-col gap-1 text-sm">
					Workspace for usage and skills
					<Select
						value={props.selectedWorkspaceId}
						onChange={(event) => props.setSelectedWorkspaceId?.(event.currentTarget.value)}
					>
						{workspaces
							.filter((ws) => ws.status === 'active')
							.map((ws) => (
								<option key={ws.id} value={ws.id}>
									{ws.name}
								</option>
							))}
					</Select>
				</label>
			) : null}
			{props.harnessUsageSummary ? (
				<WorkspaceUsageCreditsSummary {...props.harnessUsageSummary} />
			) : null}
			{props.extensionsUnavailableMessage ? (
				<Alert variant="warning">{props.extensionsUnavailableMessage}</Alert>
			) : props.extensionsLoading ? (
				<Skeleton size="sm" />
			) : null}
		</>
	);
}
