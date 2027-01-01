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
