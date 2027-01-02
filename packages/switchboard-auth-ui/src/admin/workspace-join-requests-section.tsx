import type { StatusBadgeTone } from '@agent-collaboration/switchboard-ui';
import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import {
	type LucideIcon,
	ClockIcon,
	HistoryIcon,
	AlertCircleIcon,
	CheckIcon,
	ChevronDownIcon,
	ShieldCheckIcon,
	XIcon,
} from 'lucide-react';
import { useId, type ReactElement } from 'react';

import { formatShortId } from './format-short-id';
import {
	describeWorkspaceJoinRequestResolution,
	formatWorkspaceJoinRequestState,
	formatWorkspaceRoleLabel,
	type WorkspaceJoinRequestRow,
	type WorkspaceJoinRequestState,
} from './workspace-membership-schema';

export type WorkspaceJoinRequestDecision = 'approve' | 'decline';

export interface WorkspaceJoinRequestsSectionProps {
	/** Pending and recently settled requests, in central's order. */
	readonly requests: readonly WorkspaceJoinRequestRow[];
	readonly loading?: boolean;
	/** Why the requests could not be read; shown as an error, never as an empty list. */
	readonly loadError?: string | null;
	/** What the last decision came to (for example a decline because the requester's standing changed). */
	readonly statusMessage?: string | null;
	readonly statusTone?: 'info' | 'destructive';
	readonly hasMore: boolean;
	readonly loadingMore?: boolean;
	readonly onLoadMore: () => void;
	/** Requests whose decision is in flight: their Approve and Decline are disabled. */
	readonly busyRequestIds?: ReadonlySet<string>;
	/** An archived workspace takes no decisions. */
	readonly archived?: boolean;
	readonly onDecide: (joinRequestId: string, decision: WorkspaceJoinRequestDecision) => void;
}

export const WORKSPACE_JOIN_REQUEST_PRESENTATION = {
	pending: {
		label: formatWorkspaceJoinRequestState('pending'),
		variant: 'warning',
		Icon: ClockIcon,
	},
	approved: {
		label: formatWorkspaceJoinRequestState('approved'),
		variant: 'positive',
		Icon: CheckIcon,
	},
	declined: {
		label: formatWorkspaceJoinRequestState('declined'),
		variant: 'destructive',
		Icon: XIcon,
	},
	withdrawn: {
		label: formatWorkspaceJoinRequestState('withdrawn'),
		variant: 'neutral',
		Icon: HistoryIcon,
	},
	expired: {
		label: formatWorkspaceJoinRequestState('expired'),
		variant: 'neutral',
		Icon: ClockIcon,
	},
	superseded: {
		label: formatWorkspaceJoinRequestState('superseded'),
		variant: 'neutral',
		Icon: HistoryIcon,
	},
} satisfies Readonly<
	Record<WorkspaceJoinRequestState, { label: string; variant: StatusBadgeTone; Icon: LucideIcon }>
>;

function JoinRequestItem(props: {
	readonly request: WorkspaceJoinRequestRow;
	readonly disabled: boolean;
	readonly onDecide: (joinRequestId: string, decision: WorkspaceJoinRequestDecision) => void;
}): ReactElement {
	const { request } = props;
	const { label, variant, Icon } = WORKSPACE_JOIN_REQUEST_PRESENTATION[request.state];
	const requester = request.requesterLabel ?? formatShortId(request.requesterPersonId);
	const resolution = describeWorkspaceJoinRequestResolution(request);
	return (
		<li
			data-sb-join-request={request.joinRequestId}
			data-sb-join-request-state={request.state}
			className="flex flex-col gap-2 py-3"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="min-w-0 truncate text-sm font-medium text-foreground" title={requester}>
					{requester}
				</span>
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge variant="neutral">
						{request.requestedRole === 'workspace_member' ? null : (
							<ShieldCheckIcon className="size-3" aria-hidden="true" />
						)}
						{formatWorkspaceRoleLabel(request.requestedRole)}
					</Badge>
					<StatusBadge tone={variant}>
						<Icon className="size-3" aria-hidden="true" />
						{label}
					</StatusBadge>
				</div>
			</div>
			{request.note !== null ? (
				<p className="text-xs break-words text-muted-foreground">{request.note}</p>
			) : null}
			{resolution !== null ? <p className="text-xs text-faint-foreground">{resolution}</p> : null}
			{request.state === 'pending' ? (
				<div className="flex flex-wrap justify-end gap-2">
					<Button
						type="button"
						size="xs"
						variant="destructive-outline"
						disabled={props.disabled}
						aria-label={`Decline join request from ${requester}`}
						onClick={(): void => {
							if (!props.disabled) props.onDecide(request.joinRequestId, 'decline');
						}}
					>
						<XIcon className="size-3.5" aria-hidden="true" />
						<span>Decline</span>
					</Button>
					<Button
						type="button"
						size="xs"
						variant="positive"
						disabled={props.disabled}
						aria-label={`Approve join request from ${requester}`}
						onClick={(): void => {
							if (!props.disabled) props.onDecide(request.joinRequestId, 'approve');
						}}
					>
						<CheckIcon className="size-3.5" aria-hidden="true" />
						<span>Approve</span>
					</Button>
				</div>
			) : null}
		</li>
	);
}

/**
 * A Workspace Manager's join requests for one workspace (DEL-04): pending ones to approve or
 * decline, recently settled ones with their outcome. Pure and prop-driven, so static routes and
 * GenUI render it alike; approving's second-factor step-up belongs to the caller.
 */
export function WorkspaceJoinRequestsSection(
	props: WorkspaceJoinRequestsSectionProps,
): ReactElement {
	const headingId = useId();
	const busyRequestIds = props.busyRequestIds ?? new Set<string>();
	const loading = props.loading === true;
	const loadError =
		!loading &&
		props.loadError !== undefined &&
		props.loadError !== null &&
		props.loadError.length > 0
			? props.loadError
			: null;
	const statusTone = props.statusTone ?? 'info';
	const statusMessage =
		props.statusMessage !== undefined &&
		props.statusMessage !== null &&
		props.statusMessage.length > 0
			? props.statusMessage
			: null;

	return (
		<section
			aria-labelledby={headingId}
			data-sb-join-requests=""
			className="flex flex-col gap-3 border-t border-border-subtle pt-4"
		>
			<h3 id={headingId} className="text-sm font-semibold text-foreground">
				Join requests
			</h3>
			{statusMessage !== null ? (
				<Alert
					role={statusTone === 'destructive' ? 'alert' : 'status'}
					data-sb-join-requests-status=""
					data-sb-join-requests-status-tone={statusTone}
					variant={statusTone}
				>
					{statusTone === 'destructive' ? (
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
					) : null}
					<AlertDescription>{statusMessage}</AlertDescription>
				</Alert>
			) : null}
			{loadError !== null ? (
				<Alert variant="destructive" data-sb-join-requests-load-error="">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
					<AlertDescription>Join requests could not be loaded. {loadError}</AlertDescription>
				</Alert>
			) : null}
			{loading ? (
				<div aria-busy="true" aria-label="Loading join requests" className="flex flex-col gap-2">
					<Skeleton size="md" />
					<Skeleton size="sm" />
				</div>
			) : props.requests.length === 0 ? (
				loadError === null ? (
					<p className="text-xs text-muted-foreground">No join requests.</p>
				) : null
			) : (
				<ul className="flex flex-col divide-y divide-border-subtle">
					{props.requests.map((request) => (
						<JoinRequestItem
							key={request.joinRequestId}
							request={request}
							disabled={props.archived === true || busyRequestIds.has(request.joinRequestId)}
							onDecide={props.onDecide}
						/>
					))}
				</ul>
			)}
			{props.hasMore ? (
				<div className="flex justify-center">
					<Button
						type="button"
						size="sm"
						variant="secondary"
						disabled={props.loadingMore === true}
						onClick={props.onLoadMore}
					>
						{props.loadingMore === true ? (
							<Spinner />
						) : (
							<ChevronDownIcon className="size-3.5" aria-hidden="true" />
						)}
						<span>Load more requests</span>
					</Button>
				</div>
			) : null}
		</section>
	);
}
