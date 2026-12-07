// Disable Zod's JIT before constructing any browser schema.
import '#sign-in-core/pages/islands/zod-without-jit';
import type { SignInErrorState } from '@agent-collaboration/switchboard-auth-ui';
import { toast } from '@agent-collaboration/switchboard-ui';
import { passkeyClient } from '@better-auth/passkey/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import type { ReactElement } from 'react';

import { verifySecondFactor } from '#sign-in-core/pages/islands/browser-second-factor';
import { mountPageIslands } from '#sign-in-core/pages/islands/mount-page-islands';
import {
	AuthErrorRouteView,
	ConsentNoticeRouteView,
	DeviceSignInRouteView,
	FactorEnrollmentRouteView,
	FactorRefusalRouteView,
	RecoveryCodesRouteView,
	SignInRouteView,
} from '#sign-in-core/pages/islands/owner-ceremonies';
import { attachPasskeySignInTurnstile } from '#sign-in-core/pages/islands/passkey-sign-in-turnstile';
import type { SignInTurnstile } from '#sign-in-core/pages/islands/sign-in-island-state';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';

async function runPasskeySignIn(
	continueLocation: string,
	turnstileMode: SignInTurnstile['kind'],
): Promise<SignInErrorState | null> {
	try {
		// The SDK applies per-call fetch options only to verification, after the options GET.
		const signInClient = createAuthClient({
			plugins: [twoFactorClient(), passkeyClient()],
			fetchOptions: {
				onRequest: (context) => attachPasskeySignInTurnstile(context, turnstileMode),
			},
		});
		const result = await signInClient.signIn.passkey({ autoFill: false });
		if (result.error !== null) {
			const message = result.error.message ?? 'Passkey sign-in did not complete.';
			toast.error(message);
			return {
				title: 'Passkey sign-in failed',
				detail: message,
			};
		}
		location.assign(continueLocation);
		return null;
	} catch (error: unknown) {
		const detail = error instanceof Error ? error.message : 'Passkey sign-in unavailable.';
		toast.error(detail);
		return {
			title: 'Passkey sign-in failed',
			detail,
		};
	}
}

export function renderCeremonyIsland(state: SignInIslandState): ReactElement | null {
	switch (state.kind) {
		case 'sign-in':
			return (
				<SignInRouteView
					state={state}
					onPasskeySignIn={(continueLocation) =>
						runPasskeySignIn(continueLocation, state.turnstile.kind)
					}
				/>
			);
		case 'factor-enrollment':
			return (
				<FactorEnrollmentRouteView
					state={state}
					onVerifyAppCode={(code): Promise<boolean> => verifySecondFactor({ factor: 'app', code })}
				/>
			);
		case 'recovery-codes':
			return <RecoveryCodesRouteView state={state} />;
		case 'factor-refusal':
			return <FactorRefusalRouteView state={state} />;
		case 'device-sign-in':
			return <DeviceSignInRouteView state={state} />;
		case 'auth-error':
			return <AuthErrorRouteView state={state} />;
		case 'consent-notice':
			return <ConsentNoticeRouteView state={state} />;
		case 'owner-ready':
		case 'signed-in-navigation':
		case 'device-approval':
		case 'organization-people':
		case 'organization-admin':
			return null;
	}
}

export { unmountPageIslands as unmountSignInIslands } from '#sign-in-core/pages/islands/mount-page-islands';

export function mountSignInIslands(page: Document): void {
	mountPageIslands(page, renderCeremonyIsland);
}
