import type { infer as SchemaValue } from 'zod';

import {
	organizationPeopleListReplySchema,
	type OrganizationPeopleListRequest,
} from '#sign-in-core/contracts/organization-membership';

import { browserAuthClient } from './browser-auth-client';
import type { RouteReadOptions } from './person-link-query-factories';
import { signInQueryKey } from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';

export const fetchPeopleList = async (request: OrganizationPeopleListRequest): Promise<unknown> => {
	let reply: unknown;
	await browserAuthClient.$fetch<unknown>('/organization/people-list', {
		method: 'GET',
		query: request,
		onResponse: async ({ response }): Promise<void> => {
			reply = await response.clone().json();
		},
	});
	return reply;
};
export function peopleListPageQuery(
	store: PersonLinkStore,
	read: typeof fetchPeopleList = fetchPeopleList,
): RouteReadOptions<SchemaValue<typeof organizationPeopleListReplySchema>> {
	const { organizationId, sessionGeneration } = store.getSnapshot();
	const request = { organizationId, offset: 0 };
	return {
		queryKey: signInQueryKey(sessionGeneration, '/api/auth/organization/people-list', request),
		staleTime: 0,
		queryFn: async () => organizationPeopleListReplySchema.parse(await read(request)),
	};
}
