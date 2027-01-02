import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';

export const signInRouteBundleKeys = ['ceremony', 'signed-in-app', 'device'] as const;
export type SignInRouteBundleKey = (typeof signInRouteBundleKeys)[number];

export const signedInRouteContextPath = '/api/fleet/signed-in-route-context';

/** A downstream distribution may add pages, never shadow core routes or service endpoints. */
export function isContributedPagePath(path: string): boolean {
	return (
		/^\/(?!\/)[^?#\\]+$/u.test(path) &&
		!/^\/(?:api|assets|oauth|\.well-known|approvals|device|sign-in|owner-ready|consent|me|machines|people|organization-admin)(?:\/|$)/u.test(
			path,
		)
	);
}

export function signInRouteBundleKey(state: SignInIslandState): SignInRouteBundleKey {
	switch (state.kind) {
		case 'signed-in-app':
		case 'organization-admin':
			return 'signed-in-app';
		case 'device-approval':
			return 'device';
		case 'organization-people':
		case 'owner-ready':
		case 'sign-in':
		case 'auth-error':
		case 'consent-notice':
		case 'device-sign-in':
		case 'factor-enrollment':
		case 'factor-refusal':
		case 'recovery-codes':
			return 'ceremony';
		default:
			return state satisfies never;
	}
}

export const signInAssetVersionHeader = 'x-switchboard-asset-version';
export const signInAssetVersionAttribute = 'data-asset-version';
