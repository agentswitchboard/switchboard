import type { KnownWorkspaceSummary } from '@agent-collaboration/switchboard-auth-ui';

import type { BoardWorkspace } from '#sign-in-core/pages/islands/boards-inbox-calls';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';

import { listWorkspacesDirectory } from './organization-admin-calls';
import type { RouteReadOptions } from './person-link-query-factories';
import {
	centralQueryKey,
	isPermissionOrAuthorityRefusal,
	listOrganizationWorkspaces,
} from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';

export { isPermissionOrAuthorityRefusal };

export type BoardsDirectoryRefusalReason = Extract<
	Awaited<ReturnType<typeof listWorkspacesDirectory>>,
	{ readonly kind: 'refused' }
>['reason'];

export type BoardsDirectoryResult =
	| {
			readonly kind: 'listed';
			readonly workspaces: readonly OrganizationWorkspace[];
	  }
	| {
			readonly kind: 'refused';
			readonly reason: BoardsDirectoryRefusalReason;
	  }
	| { readonly kind: 'unavailable' };

export function boardsDirectoryFailureMessage(
	outcome: { readonly kind: 'refused'; readonly reason: string } | { readonly kind: 'unavailable' },
): string {
	if (outcome.kind === 'unavailable') return 'Workspaces are unavailable. Refresh to try again.';
	if (outcome.reason === 'notPermitted') return 'You do not have permission to read this board.';
	if (outcome.reason === 'authorityLapsed' || outcome.reason === 'sessionProofNotAccepted')
		return 'Sign in again to view this board.';
	return 'Switchboard could not load this board. Refresh to try again.';
}

export function mergeKnownWorkspaces(
	previous: readonly KnownWorkspaceSummary[],
	items: readonly OrganizationWorkspace[],
): readonly KnownWorkspaceSummary[] {
	if (
		previous.length === items.length &&
		previous.every(
			({ id, name }, index) => id === items[index]?.workspaceId && name === items[index]?.name,
		)
	)
		return previous;
	return items.map(({ workspaceId, name }) => ({ id: workspaceId, name }));
}

export function mergeBoardWorkspaces(
	previous: readonly BoardWorkspace[] | null,
	items: readonly OrganizationWorkspace[],
): readonly BoardWorkspace[] {
	const active = items.filter((item) => item.state === 'active');
	if (
		previous !== null &&
		previous.length === active.length &&
		previous.every(
			({ workspaceId, name }, index) =>
				workspaceId === active[index]?.workspaceId && name === active[index]?.name,
		)
	)
		return previous;
	return active.map(({ workspaceId, name }) => ({ workspaceId, name }));
}

/** A partial Manage read can rename or hide known rows, but cannot narrow a complete directory. */
export function mergePartialKnownWorkspaces(
	previous: readonly KnownWorkspaceSummary[],
	items: readonly OrganizationWorkspace[],
	hiddenWorkspaceIds: ReadonlySet<string>,
): readonly KnownWorkspaceSummary[] {
	const names = new Map(items.map((workspace) => [workspace.workspaceId, workspace.name]));
	const next = previous
		.filter((workspace) => !hiddenWorkspaceIds.has(workspace.id))
		.map((workspace) => {
			const name = names.get(workspace.id);
			return name === undefined || name === workspace.name ? workspace : { ...workspace, name };
		});
	return next.length === previous.length &&
		next.every((workspace, index) => workspace === previous[index])
		? previous
		: next;
}

export function withoutHiddenBoardWorkspaces(
	previous: readonly BoardWorkspace[] | null,
	hiddenWorkspaceIds: ReadonlySet<string>,
): readonly BoardWorkspace[] | null {
	if (
		previous === null ||
		!previous.some((workspace) => hiddenWorkspaceIds.has(workspace.workspaceId))
	)
		return previous;
	return previous.filter((workspace) => !hiddenWorkspaceIds.has(workspace.workspaceId));
}

export function boardsDirectoryQuery(
	store: PersonLinkStore,
	owner: boolean,
	nextId: () => string,
): RouteReadOptions<BoardsDirectoryResult> {
	const { organizationId, sessionGeneration } = store.getSnapshot();
	return {
		queryKey: centralQueryKey(sessionGeneration, organizationId, listOrganizationWorkspaces, {
			shape: 'boards',
			owner,
		}),
		staleTime: 15_000,
		queryFn: async (): Promise<BoardsDirectoryResult> => {
			const directory = await listWorkspacesDirectory({
				link: store.link,
				confirmSecondFactor: async () => false,
				nextId,
			});
			if (directory.kind === 'unavailable') return { kind: 'unavailable' };
			if (directory.kind === 'refused') return { kind: 'refused', reason: directory.reason };
			return {
				kind: 'listed',
				workspaces: directory.entries
					.filter((entry) => owner || entry.callerMembership !== 'notMember')
					.map((entry) => entry.workspace),
			};
		},
	};
}
