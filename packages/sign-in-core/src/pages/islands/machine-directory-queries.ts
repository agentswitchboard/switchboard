import { centralQueryKey, PersonLinkQueryFailure } from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';
import { loadOrganizationMachinesPage, machinePageFailure } from './person-machines-calls';

type InventoryPage = Awaited<ReturnType<typeof loadOrganizationMachinesPage>>;
export function machinesInventoryQuery(
	store: PersonLinkStore,
	nextId: () => string,
): {
	readonly queryKey: ReturnType<typeof centralQueryKey>;
	readonly staleTime: number;
	readonly initialPageParam: string | null;
	readonly queryFn: (context: { readonly pageParam: string | null }) => Promise<InventoryPage>;
	readonly getNextPageParam: (page: InventoryPage) => string | null;
} {
	const { sessionGeneration, organizationId } = store.getSnapshot();
	const queryKey = centralQueryKey(sessionGeneration, organizationId, 'listOrganizationMachines', {
		shape: 'infinite',
		limit: 50,
		stateFilter: 'all',
	});
	return {
		queryKey,
		initialPageParam: null,
		staleTime: 15_000,
		queryFn: async ({ pageParam }) => {
			const initial = pageParam === null && !store.queryClient.getQueryData(queryKey);
			const page = await loadOrganizationMachinesPage({
				link: store.checked,
				nextId,
				...(pageParam === null ? {} : { after: pageParam }),
			}).catch((error: unknown): InventoryPage => {
				if (!initial || !(error instanceof PersonLinkQueryFailure)) throw error;
				if (error.detail.kind === 'link-refused' && error.detail.reason.kind === 'notPermitted')
					return { kind: 'not-permitted' };
				return {
					kind: 'unavailable',
					message: 'Machines could not be loaded right now. Try again.',
				};
			});
			if (!initial && page.kind !== 'loaded') throw new Error(machinePageFailure(page).message);
			return page;
		},
		getNextPageParam: (page) => (page.kind === 'loaded' ? page.next : null),
	};
}
