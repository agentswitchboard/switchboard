import { listWorkspacesDirectory } from './organization-admin-calls';
import type { RouteReadOptions } from './person-link-query-factories';
import { centralQueryKey } from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';

type DirectoryResult =
	| {
			readonly kind: 'listed';
			readonly workspaces: readonly import('#sign-in-core/person-link/person-link-calls').OrganizationWorkspace[];
	  }
	| { readonly kind: 'unavailable' | 'refused' };
export function boardsDirectoryQuery(
	store: PersonLinkStore,
	owner: boolean,
	nextId: () => string,
): RouteReadOptions<DirectoryResult> {
	const { organizationId, sessionGeneration } = store.getSnapshot();
	return {
		queryKey: centralQueryKey(sessionGeneration, organizationId, 'listOrganizationWorkspaces', {
			shape: 'boards',
			owner,
		}),
		staleTime: 15_000,
		queryFn: async () => {
			const directory = await listWorkspacesDirectory({
				link: store.link,
				confirmSecondFactor: async () => false,
				nextId,
			});
			if (directory.kind !== 'listed') return { kind: directory.kind };
			return {
				kind: 'listed',
				workspaces: directory.entries
					.filter((entry) => owner || entry.callerMembership !== 'notMember')
					.map((entry) => entry.workspace),
			};
		},
	};
}
