import { queryOptions, type FetchQueryOptions } from '@tanstack/react-query';

import type { OrganizationAdminOverview } from '../organization-admin-calls';
import {
	centralQueryKey,
	PersonLinkQueryFailure,
	readOrganizationChangeRecords,
} from '../person-link-query-factories';
import type { PersonLinkStore } from '../person-link-store';
import { loadOrganizationAdminOverview } from './organization-admin-manage-calls';

type LoadedOverview = Extract<OrganizationAdminOverview, { kind: 'loaded' }>;

export function organizationAdminOverviewQueryOptions(
	input: Parameters<typeof loadOrganizationAdminOverview>[0] & { readonly store: PersonLinkStore },
): FetchQueryOptions<LoadedOverview, PersonLinkQueryFailure> {
	const scope = input.store.getSnapshot();
	return queryOptions<LoadedOverview, PersonLinkQueryFailure>({
		retry: false,
		networkMode: 'always',
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		staleTime: 15_000,
		gcTime: 300_000,
		queryKey: centralQueryKey(
			scope.sessionGeneration,
			scope.organizationId,
			readOrganizationChangeRecords,
			{ overview: true },
		),
		queryFn: async () => {
			const result = await loadOrganizationAdminOverview({
				...input,
				onFailure: (detail) => {
					throw new PersonLinkQueryFailure(detail);
				},
			});
			if (result.kind !== 'loaded') throw new PersonLinkQueryFailure({ kind: 'unavailable' });
			return result;
		},
	});
}
