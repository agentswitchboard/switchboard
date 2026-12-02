import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import { pageDocument } from '#sign-in-core/pages/page-document';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

export function renderOrganizationPeoplePage(props: {
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly nonce: PageNonce;
	readonly headers?: Headers;
}): Response {
	const document = pageDocument({
		title: 'People',
		state: {
			kind: 'organization-people',
			organizationId: props.organizationId,
			organizationName: props.organizationName,
		},
		nonce: props.nonce,
		...(props.headers === undefined ? {} : { headers: props.headers }),
		challenge: 'none',
	});
	return new Response(document.html, { headers: document.headers });
}
