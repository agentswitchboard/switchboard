import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/**
 * Whether the `/organization-admin` page offers the Org Owner's self-join of an unjoined workspace
 * (R6) and shows every workspace (R8). Only the Owner role holds `workspace:joinAny` in M2b
 * (`organization-access-control.ts`; no admin role until Central's DEL-04 rollout), so the page's
 * organization's role decides it; central still checks the grant on every join. The standalone
 * page, served without the signed-in shell, is the Owner's own.
 */
export function canJoinWorkspacesAsOwnerForState(state: {
	readonly organizationId: OrganizationId;
	readonly navigation?: SignedInNavigationState | undefined;
}): boolean {
	const { navigation } = state;
	if (navigation === undefined) return true;
	const pageOrganization = [navigation.activeOrganization, ...navigation.choices].find(
		(choice) => choice.organizationId === state.organizationId,
	);
	return pageOrganization?.role === 'owner';
}
