import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { LogInIcon, UsersIcon } from 'lucide-react';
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

/**
 * Viewer membership for one `WorkspacesPanel` row: `Joined · <role>` with a `Members` action, or
 * `Not joined` / `Join requested` with the Org Owner's explicit `Join workspace` action (R6,
 * disabled when archived).
 */
export function WorkspaceMembershipCell(props: WorkspaceMembershipCellProps): ReactElement | null {
	const { status } = props;
	if (status === undefined) return null;
	if (status.kind === 'joined') {
		const onOpenMembers = props.onOpenMembers;
		return (
			<div className="flex flex-wrap items-center gap-2">
				<Badge variant="accent">Joined · {formatWorkspaceRoleShortLabel(status.role)}</Badge>
				{onOpenMembers !== undefined ? (
					<Button
						type="button"
						size="xs"
						variant="secondary"
						aria-label={`Members of ${props.workspaceName}`}
						onClick={(): void => {
							onOpenMembers(props.workspaceId);
						}}
					>
						<UsersIcon className="size-3.5" aria-hidden="true" />
						<span>Members</span>
					</Button>
				) : null}
			</div>
		);
	}
	const onJoinWorkspaceAsOwner = status.canJoinAsOwner ? props.onJoinWorkspaceAsOwner : undefined;
	return (
		<div className="flex flex-col gap-1">
			<div className="flex flex-wrap items-center gap-2">
				{status.kind === 'joinPending' ? (
					<Badge variant="warning">Join requested</Badge>
				) : (
					<Badge variant="neutral">Not joined</Badge>
				)}
				{onJoinWorkspaceAsOwner !== undefined ? (
					<Button
						type="button"
						size="xs"
						aria-label={`Join ${props.workspaceName}`}
						disabled={status.archived || props.joining}
						onClick={(): void => {
							onJoinWorkspaceAsOwner(props.workspaceId);
						}}
					>
						{props.joining ? <Spinner /> : <LogInIcon className="size-3.5" aria-hidden="true" />}
						<span>Join workspace</span>
					</Button>
				) : null}
			</div>
			{onJoinWorkspaceAsOwner !== undefined && status.archived ? (
				<span className="text-xs text-faint-foreground">Archived workspaces can't be joined.</span>
			) : null}
		</div>
	);
}
