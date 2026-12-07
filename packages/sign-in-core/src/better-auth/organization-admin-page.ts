import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import { mintPageNonce } from '#sign-in-core/contracts/page-nonce';
import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import type { SignInCrypto, Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import { renderOrganizationAdminPage } from '#sign-in-core/pages/organization-admin-page';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

export const organizationAdminPagePath = '/organization-admin';

/**
 * The admin page client's registered redirect. Never served: the in-process authorization stops
 * at the redirect and reads its code.
 */
export function adminPageRedirectUri(configuration: Pick<SignInConfiguration, 'issuer'>): string {
	return new URL('/organization-admin/callback', configuration.issuer).toString();
}

/**
 * The owner page for B2's admin commands: create a workspace, list the organization's
 * workspaces and its change records. It holds no long-lived token or key. Its island mints a
 * web person-link token with the browser's session cookie, dials central's `/ws/web` with it
 * and makes each call to central over that link. On `secondFactorRequired` it runs the existing
 * app-code or recovery-code confirmation, opens a new link (whose token carries the renewed
 * factor) and retries that one action once; a cancelled or failed confirmation sends nothing.
 */
export function organizationAdminPage(props: {
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly viewerPersonId?: string;
	/**
	 * UUIDv7 from the injected ID source: central's ledger key and, for a create, the
	 * workspace's ID. Kept on this page's retries after no answer; replaced once central has
	 * answered a create `nameInUse` or `conflict`, since a corrected request under the same ID
	 * is a conflict by design.
	 */
	readonly operationId: Uuid7;
	readonly showPeopleLink: boolean;
	readonly navigation?: SignedInNavigationState;
	/** Mints this render's script nonce (S1). */
	readonly crypto: SignInCrypto;
	/** Central's person-link origin, the only one the page's CSP lets the island connect to. */
	readonly centralWebSocketOrigin: string;
}): Response {
	return renderOrganizationAdminPage({
		organizationId: props.organizationId,
		organizationName: props.organizationName,
		...(props.viewerPersonId === undefined ? {} : { viewerPersonId: props.viewerPersonId }),
		operationId: props.operationId,
		showPeopleLink: props.showPeopleLink,
		...(props.navigation === undefined ? {} : { navigation: props.navigation }),
		nonce: mintPageNonce(props.crypto),
		centralWebSocketOrigin: props.centralWebSocketOrigin,
	});
}
