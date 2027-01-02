import '#sign-in-core/pages/islands/zod-without-jit';
import {
	ChunkErrorRecoveryProvider,
	ChunkErrorBoundary,
	lazyChunk,
} from '@agent-collaboration/switchboard-ui';
import { RouterProvider, type RouterHistory } from '@tanstack/react-router';
import { Suspense, type ReactElement } from 'react';

import { signInAssetVersionAttribute } from '#sign-in-core/contracts/sign-in-route-bundles';

import { mountPageIslands } from './mount-page-islands';
import { RouteTransitionSkeleton } from './route-transition-skeleton';
import type { SignInIslandState } from './sign-in-island-state';
import { createSignedInApp } from './signed-in-app-factory';

const standaloneChunkErrorRecovery = { onReload: (): void => location.reload() };
const StandaloneAdmin = lazyChunk(async () => {
	const { renderOrganizationAdminIsland } = await import('./organization-admin-island');
	return {
		default: ({ state }: { readonly state: SignInIslandState }): ReactElement | null =>
			renderOrganizationAdminIsland(state),
	};
});

export function renderSignedInApp(
	state: SignInIslandState,
	history?: RouterHistory,
	root?: HTMLElement,
): ReactElement | null {
	if (state.kind === 'organization-admin')
		return (
			<ChunkErrorRecoveryProvider value={standaloneChunkErrorRecovery}>
				<ChunkErrorBoundary onRetry={StandaloneAdmin.retry}>
					<Suspense fallback={<RouteTransitionSkeleton />}>
						<StandaloneAdmin state={state} />
					</Suspense>
				</ChunkErrorBoundary>
			</ChunkErrorRecoveryProvider>
		);
	if (state.kind !== 'signed-in-app') return null;
	const assetVersion = root?.getAttribute(signInAssetVersionAttribute);
	const { router } = createSignedInApp({
		...(assetVersion ? { assetVersion } : {}),
		initialState: state,
		...(history ? { history } : {}),
	});
	return <RouterProvider router={router} />;
}

export { unmountPageIslands as unmountSignInIslands } from './mount-page-islands';
export function mountSignInIslands(page: Document): void {
	mountPageIslands(page, (state, root) => renderSignedInApp(state, undefined, root));
}
