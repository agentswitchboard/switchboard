import { user } from '@agent-collaboration/sign-in-core';
import type { SocialLoginProvider } from '@agent-collaboration/sign-in-core/better-auth';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import type { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';

type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;

interface PeopleBrowserSignIn {
	readonly harness: Harness;
	readonly email: string;
	readonly provider?: SocialLoginProvider;
	readonly verified?: boolean;
}

/** Real social redirect/callback and cookie jar; only the external provider is controlled. */
export async function signInPeopleBrowser(props: PeopleBrowserSignIn): Promise<string> {
	return (await signInPeopleBrowserWithCallbackLocation(props)).personId;
}

/**
 * The same real sign-in, started with the sign-in page's own `callback` when a case follows a
 * continuation (`/owner-ready` otherwise), returning where the provider callback's `302` sends the
 * browser so the case follows that exact Location.
 */
export async function signInPeopleBrowserWithCallbackLocation(
	props: PeopleBrowserSignIn & { readonly callbackURL?: string },
): Promise<{ readonly personId: string; readonly callbackLocation: URL }> {
	const { harness, email } = props;
	harness.useBrowser(email);
	harness.clearBrowserSession();
	const provider = props.provider ?? 'google';
	const start = await harness.auth('/api/auth/sign-in/social', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-captcha-response': harness.turnstile.issueToken({
				action: 'sign_in_social',
				hostname: new URL(harness.issuer).hostname,
				verdict: 'accepted',
			}),
		},
		body: JSON.stringify({
			provider,
			callbackURL: props.callbackURL ?? new URL('/owner-ready', harness.issuer).toString(),
		}),
	});
	if (!start.ok) {
		// Only the refusal's status, its retry window and its error code: never a body that could carry a credential.
		const refusal = z
			.looseObject({ error: z.string().optional(), code: z.string().optional() })
			.catch({})
			.parse(await start.json().catch((): null => null));
		throw new Error(
			`People social start refused: ${String(start.status)} ${refusal.code ?? refusal.error ?? ''} retry-after=${start.headers.get('retry-after') ?? 'none'}`,
		);
	}
	const location = z.object({ url: z.url() }).parse(await start.json()).url;
	const callback = harness.providerCallback(
		provider,
		new URL(location),
		email,
		props.verified ?? true,
	);
	const signedIn = await harness.auth(callback.toString(), {
		headers: { 'sec-fetch-mode': 'navigate', accept: 'text/html' },
	});
	const callbackLocation = new URL(signedIn.headers.get('location') ?? 'invalid:', harness.issuer);
	if (signedIn.status !== 302 || callbackLocation.searchParams.has('error'))
		throw new Error('People provider callback refused');
	const personId = z
		.object({ id: z.uuidv7() })
		.parse(
			(await harness.database.select({ id: user.id }).from(user).where(eq(user.email, email)))[0],
		).id;
	return { personId, callbackLocation };
}

export function peoplePost(
	harness: Harness,
	pathname: string,
	body: Readonly<Record<string, unknown>>,
	cookie?: string,
): Promise<Response> {
	return harness.auth('/api/auth/organization/' + pathname, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...(cookie === undefined ? {} : { cookie }) },
		body: JSON.stringify(body),
	});
}

/** Normal people setup confirms the native app; cases examining provider-only state use signInPeopleBrowser explicitly. */
export async function signInConfirmedPeopleBrowser(
	props: Parameters<typeof signInPeopleBrowser>[0],
): Promise<string> {
	const personId = await signInPeopleBrowser(props);
	await props.harness.totpAuthenticator.ensureConfirmed(props.email, props.harness.auth);
	return personId;
}
