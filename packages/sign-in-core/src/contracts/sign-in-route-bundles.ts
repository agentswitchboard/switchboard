import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';

export const signInRouteBundleKeys = [
	'ceremony',
	'me',
	'organization-admin',
	'people',
	'approvals',
	'device',
] as const;
export type SignInRouteBundleKey = (typeof signInRouteBundleKeys)[number];

const signedInNavigationBundleKeys = {
	'/approvals': 'approvals',
	'/me': 'me',
	'/people': 'people',
	// These URLs normally use their own state kinds. Keep the navigation variant's people view.
	'/organization-admin': 'people',
	'/device': 'people',
} satisfies Record<SignedInNavigationState['page'], SignInRouteBundleKey>;

export function signInRouteBundleKey(state: SignInIslandState): SignInRouteBundleKey {
	switch (state.kind) {
		case 'signed-in-navigation':
			return signedInNavigationBundleKeys[state.navigation.page];
		case 'owner-ready':
			return 'me';
		case 'organization-admin':
			return 'organization-admin';
		case 'organization-people':
			return 'people';
		case 'device-approval':
			return 'device';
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
