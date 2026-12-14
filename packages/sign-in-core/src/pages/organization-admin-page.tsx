import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import {
	signedInNavigationStateSchema,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import type { Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import { pageDocument } from '#sign-in-core/pages/page-document';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/** The admin page bootstraps the viewer identity and dials central's `/ws/web` directly. */
export function renderOrganizationAdminPage(props: {
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly viewerPersonId?: string;
	readonly operationId: Uuid7;
	readonly showPeopleLink: boolean;
	readonly navigation?: SignedInNavigationState;
	readonly nonce: PageNonce;
	/** The one central origin the island's link may connect to (C3). */
	readonly centralWebSocketOrigin: string;
}): Response {
	const navigation =
		props.navigation === undefined
			? undefined
			: signedInNavigationStateSchema.parse(props.navigation);
	const document = pageDocument({
		title: 'Workspaces',
		state:
			navigation === undefined
				? {
						kind: 'organization-admin',
						organizationId: props.organizationId,
						organizationName: props.organizationName,
						...(props.viewerPersonId === undefined ? {} : { viewerPersonId: props.viewerPersonId }),
						operationId: props.operationId,
						showPeopleLink: props.showPeopleLink,
					}
				: {
						kind: 'signed-in-app',
						navigation,
						centralWebSocketOrigin: props.centralWebSocketOrigin,
						initialRouteContext: {
							kind: 'organization-admin',
							operationId: props.operationId,
							...(props.viewerPersonId === undefined
								? {}
								: { viewerPersonId: props.viewerPersonId }),
						},
					},
		nonce: props.nonce,
		centralWebSocketOrigin: props.centralWebSocketOrigin,
		challenge: 'none',
	});
	return new Response(document.html, { headers: document.headers });
}
