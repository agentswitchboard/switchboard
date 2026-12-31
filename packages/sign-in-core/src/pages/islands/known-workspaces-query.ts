import type { RouteReadOptions } from './person-link-query-factories';
import { centralQueryKey, PersonLinkQueryFailure } from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';
// A read started before a disconnect must not initiate a new dial when its chunk arrives.
// The link keeper catches up active failed reads on reconnect.
export async function loadDirectoryCalls(
	store: PersonLinkStore,
): Promise<typeof import('./person-machines-calls')> {
	const started = store.getSnapshot();
	const calls = await import('./person-machines-calls');
	if (started.status !== 'reconnecting' && store.getSnapshot().status === 'reconnecting')
		throw new PersonLinkQueryFailure({ kind: 'unavailable' });
	return calls;
}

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
			(await loadDirectoryCalls(store)).loadMachinesKnownWorkspaces({
				link: store.checked,
				nextId,
			}),
	};
}
