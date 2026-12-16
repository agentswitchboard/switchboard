import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { ShieldCheckIcon, UsersIcon, ClockIcon, UserPlusIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import {
	formatWorkspaceRoleShortLabel,
	type WorkspaceMembershipStatus,
} from './workspace-membership-schema';

export interface WorkspaceMembershipCellProps {
	readonly workspaceId: string;
	readonly workspaceName: string;
	/** `undefined` when the caller has no membership fact for this workspace; renders nothing. */
	readonly status: WorkspaceMembershipStatus | undefined;
	readonly joining: boolean;
	readonly onOpenMembers: ((workspaceId: string) => void) | undefined;
	readonly onJoinWorkspaceAsOwner: ((workspaceId: string) => void) | undefined;
}

export function WorkspaceViewerRole(props: {
	readonly status: WorkspaceMembershipStatus | undefined;
}): ReactElement | null {
	const { status } = props;
	if (status === undefined) return null;
	if (status.kind === 'joinPending') return <Badge variant="warning">Pending</Badge>;
	if (status.kind === 'notJoined') return <span className="text-muted-foreground">—</span>;
	if (status.role === 'workspace_member') return <Badge variant="neutral">Member</Badge>;
	return (
		<Badge variant="neutral">
			<ShieldCheckIcon className="size-3" aria-hidden="true" />
			{formatWorkspaceRoleShortLabel(status.role)}
		</Badge>
	);
}

/** Access action for one workspace row. Self-join is available to Org Owners (R6). */
export function WorkspaceMembershipCell(props: WorkspaceMembershipCellProps): ReactElement | null {
	const { status } = props;
	if (status === undefined) return null;
	if (status.kind === 'joined') {
		const onOpenMembers = props.onOpenMembers;
		if (onOpenMembers === undefined) return null;
		return (
			<Button
				type="button"
				size="xs"
				variant="outline"
				aria-label={`Members of ${props.workspaceName}`}
				onClick={(): void => {
					onOpenMembers(props.workspaceId);
				}}
			>
				<UsersIcon className="size-3.5" aria-hidden="true" />
				Members
			</Button>
		);
	}
	const onJoinWorkspaceAsOwner = status.canJoinAsOwner ? props.onJoinWorkspaceAsOwner : undefined;
	if (status.kind === 'joinPending' && onJoinWorkspaceAsOwner === undefined) {
		return (
			<Button type="button" size="xs" variant="outline" disabled>
				<ClockIcon className="size-3.5" aria-hidden="true" />
				Requested
			</Button>
		);
	}
	if (onJoinWorkspaceAsOwner === undefined) return null;
	return (
		<div className="flex flex-col items-end gap-1">
			<Button
				type="button"
				size="xs"
				aria-label={`Join ${props.workspaceName}`}
				disabled={status.archived || props.joining}
				onClick={(): void => {
					onJoinWorkspaceAsOwner(props.workspaceId);
				}}
			>
				{props.joining ? <Spinner /> : <UserPlusIcon className="size-3.5" aria-hidden="true" />}
				<span>Join</span>
			</Button>
			{status.archived ? (
				<span className="text-xs text-faint-foreground">Archived workspaces can't be joined.</span>
			) : null}
		</div>
	);
}
