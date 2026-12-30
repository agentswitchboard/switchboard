import type { RouteReadOptions } from './person-link-query-factories';
import { centralQueryKey } from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';
export function machinesKnownWorkspacesQuery(
	store: PersonLinkStore,
	nextId: () => string,
): RouteReadOptions<
	Awaited<ReturnType<typeof import('./person-machines-calls').loadMachinesKnownWorkspaces>>
> {
	const { sessionGeneration, organizationId } = store.getSnapshot();
	return {
		queryKey: centralQueryKey(sessionGeneration, organizationId, 'listOrganizationWorkspaces', {
			shape: 'options',
			limit: 100,
		}),
		staleTime: 15_000,
		retryOnMount: false,
		queryFn: async () =>
			(await import('./person-machines-calls')).loadMachinesKnownWorkspaces({
				link: store.checked,
				nextId,
			}),
	};
}
