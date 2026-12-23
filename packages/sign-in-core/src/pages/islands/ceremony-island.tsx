// Disable Zod's JIT before constructing any browser schema.
import '#sign-in-core/pages/islands/zod-without-jit';
import type { SignInErrorState } from '@agent-collaboration/switchboard-auth-ui';
import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import { toast } from '@agent-collaboration/switchboard-ui';
import { passkeyClient } from '@better-auth/passkey/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import { Suspense, type ReactElement } from 'react';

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

import { OwnerReadyRouteView } from './owner-ready-route';
import { confirmBrowserPasskey } from './passkey-step-up';

const IsolatedPeople = lazyChunk(async () => {
	const { renderPeopleIsland } = await import('./people-island');
	return {
		default: ({ state }: { readonly state: SignInIslandState }): ReactElement | null =>
			renderPeopleIsland(state),
	};
});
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
		const detail =
			error instanceof Error
				? error.message
				: 'Switchboard could not sign you in. Try your passkey again.';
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
			return (
				<OwnerReadyRouteView
					state={state}
					onAddPasskey={async (): Promise<boolean> => {
						const [{ browserAuthClient }, { defaultPasskeyName }] = await Promise.all([
							import('./browser-auth-client'),
							import('./me-island'),
						]);
						const result = await browserAuthClient.passkey.addPasskey({
							name: defaultPasskeyName(navigator.userAgent),
						});
						return result.error === null;
					}}
					onConfirmPasskey={confirmBrowserPasskey}
					onVerifyAppCode={(code): Promise<boolean> => verifySecondFactor({ factor: 'app', code })}
					onVerifyRecoveryCode={(code): Promise<boolean> =>
						verifySecondFactor({ factor: 'recovery', code })
					}
				/>
			);
		case 'organization-people':
			return (
				<ChunkErrorBoundary onRetry={IsolatedPeople.retry}>
					<Suspense
						fallback={
							<div role="status" aria-busy="true" className="min-h-64 p-4">
								Loading people…
							</div>
						}
					>
						<IsolatedPeople state={state} />
					</Suspense>
				</ChunkErrorBoundary>
			);
		case 'signed-in-app':
		case 'device-approval':
		case 'organization-admin':
			return null;
		default:
			return state satisfies never;
	}
}

export { unmountPageIslands as unmountSignInIslands } from '#sign-in-core/pages/islands/mount-page-islands';

export function mountSignInIslands(page: Document): void {
	mountPageIslands(page, renderCeremonyIsland);
}
