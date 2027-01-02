import type { KnownWorkspaceSummary } from '@agent-collaboration/switchboard-auth-ui';

import type { BoardWorkspace } from '#sign-in-core/pages/islands/boards-inbox-calls';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';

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
