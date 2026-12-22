// The all-route entry remains available to callers that mount mixed island states.
import '#sign-in-core/pages/islands/zod-without-jit';
import { createMemoryHistory } from '@tanstack/react-router';

import { approvalsDeeplinkPath } from '#sign-in-core/contracts/sign-in-navigation';
import { signInRouteBundleKey } from '#sign-in-core/contracts/sign-in-route-bundles';
import { renderCeremonyIsland } from '#sign-in-core/pages/islands/ceremony-island';
import { renderDeviceIsland } from '#sign-in-core/pages/islands/device-island';
import { mountPageIslands } from '#sign-in-core/pages/islands/mount-page-islands';

import type { SignInIslandState } from './sign-in-island-state';
import { renderSignedInApp } from './signed-in-app-island';

export { defaultPasskeyName } from '#sign-in-core/pages/islands/me-island';
export { loadViewerPersonId } from '#sign-in-core/pages/islands/organization-admin-island';

const renderRouteIsland = {
	ceremony: renderCeremonyIsland,
	device: renderDeviceIsland,
	'signed-in-app': (state: SignInIslandState) =>
		renderSignedInApp(
			state,
			createMemoryHistory({
				initialEntries: [
					state.kind !== 'signed-in-app'
						? '/organization-admin'
						: state.navigation.focusedApprovalId === undefined
							? state.navigation.page === '/me'
								? '/me' + window.location.search
								: state.navigation.page
							: approvalsDeeplinkPath(state.navigation.focusedApprovalId),
				],
			}),
		),
};

export function mountSignInIslands(page: Document): void {
	mountPageIslands(page, (state) => renderRouteIsland[signInRouteBundleKey(state)](state));
}
