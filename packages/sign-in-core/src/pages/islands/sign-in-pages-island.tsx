// The all-route entry remains available to callers that mount mixed island states.
import '#sign-in-core/pages/islands/zod-without-jit';
import { signInRouteBundleKey } from '#sign-in-core/contracts/sign-in-route-bundles';
import { renderApprovalsIsland } from '#sign-in-core/pages/islands/approvals-island';
import { renderCeremonyIsland } from '#sign-in-core/pages/islands/ceremony-island';
import { renderDeviceIsland } from '#sign-in-core/pages/islands/device-island';
import { renderMeIsland } from '#sign-in-core/pages/islands/me-island';
import { mountPageIslands } from '#sign-in-core/pages/islands/mount-page-islands';
import { renderOrganizationAdminIsland } from '#sign-in-core/pages/islands/organization-admin-island';
import { renderPeopleIsland } from '#sign-in-core/pages/islands/people-island';

export { defaultPasskeyName } from '#sign-in-core/pages/islands/me-island';
export { loadViewerPersonId } from '#sign-in-core/pages/islands/organization-admin-island';

const renderRouteIsland = {
	approvals: renderApprovalsIsland,
	ceremony: renderCeremonyIsland,
	device: renderDeviceIsland,
	me: renderMeIsland,
	'organization-admin': renderOrganizationAdminIsland,
	people: renderPeopleIsland,
};

export function mountSignInIslands(page: Document): void {
	mountPageIslands(page, (state) => renderRouteIsland[signInRouteBundleKey(state)](state));
}
