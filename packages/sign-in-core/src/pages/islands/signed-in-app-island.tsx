import '#sign-in-core/pages/islands/zod-without-jit';
import { RouterProvider, type RouterHistory } from '@tanstack/react-router';
import { lazy, Suspense, type ReactElement } from 'react';

import { mountPageIslands } from './mount-page-islands';
import type { SignInIslandState } from './sign-in-island-state';
import { createSignedInApp } from './signed-in-app-factory';

const StandaloneAdmin = lazy(async () => {
	const { renderOrganizationAdminIsland } = await import('./organization-admin-island');
	return {
		default: ({ state }: { readonly state: SignInIslandState }): ReactElement | null =>
			renderOrganizationAdminIsland(state),
	};
});

export function renderSignedInApp(
	state: SignInIslandState,
	history?: RouterHistory,
): ReactElement | null {
	if (state.kind === 'organization-admin')
		return (
			<Suspense fallback={null}>
				<StandaloneAdmin state={state} />
			</Suspense>
		);
	if (state.kind !== 'signed-in-app') return null;
	const { router } = createSignedInApp({ initialState: state, ...(history ? { history } : {}) });
	return <RouterProvider router={router} />;
}

export { unmountPageIslands as unmountSignInIslands } from './mount-page-islands';
export function mountSignInIslands(page: Document): void {
	mountPageIslands(page, renderSignedInApp);
}
