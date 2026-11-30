import { session } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { signInConfirmedPeopleBrowser } from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();

const ownerEmail = 'owner@example.invalid';

it('handles front doors, auth error HTML, consent, signed-in /sign-in redirect, and read-only /me & /people after the 15-minute step-up window elapses', async () => {
	const harness = await startLocalAuthHarness();
	try {
		// Signed-out front doors redirect cleanly instead of returning 404 JSON or spoofed signed-in UI.
		const rootSignedOut = await harness.auth('/', { headers: { cookie: '' } });
		expect(rootSignedOut.status).toBe(303);
		expect(rootSignedOut.headers.get('location')).toBe('/sign-in');

		const readySignedOut = await harness.auth('/owner-ready', { headers: { cookie: '' } });
		expect(readySignedOut.status).toBe(303);
		expect(readySignedOut.headers.get('location')).toBe('/sign-in');

		const consentSignedOut = await harness.auth('/consent', { headers: { cookie: '' } });
		expect(consentSignedOut.status).toBe(303);
		expect(consentSignedOut.headers.get('location')).toBe('/sign-in');

		const errorPage = await harness.auth(
			`/api/auth/error?error=${encodeURIComponent('not-allowed')}`,
			{ headers: { cookie: '' } },
		);
		expect(errorPage.status).toBe(200);
		expect(errorPage.headers.get('content-type')).toBe('text/html; charset=utf-8');
		const errorHtml = await errorPage.text();
		expect(errorHtml).toContain('Back to Sign in');
		expect(errorHtml).toContain('not-allowed');

		// Signed-in owner with an active organization.
		await signInConfirmedPeopleBrowser({ harness, email: ownerEmail });
		await ensureLocalOwnerOrganization({ auth: harness.auth, database: harness.database });

		const rootSignedIn = await harness.auth('/');
		expect(rootSignedIn.status).toBe(303);
		expect(rootSignedIn.headers.get('location')).toBe('/organization-admin');

		const signInSignedIn = await harness.auth('/sign-in');
		expect(signInSignedIn.status).toBe(303);
		expect(signInSignedIn.headers.get('location')).toBe('/organization-admin');

		// Active error query on /sign-in does not redirect loop.
		const signInWithError = await harness.auth('/sign-in?error=not-allowed');
		expect(signInWithError.status).toBe(200);

		const consentSignedIn = await harness.auth('/consent');
		expect(consentSignedIn.status).toBe(200);
		expect(await consentSignedIn.text()).toContain('/organization-admin');

		// /owner-ready without CLI resume hides Continue to management CLI and exposes navigation links.
		const readySignedIn = await harness.auth('/owner-ready');
		expect(readySignedIn.status).toBe(200);
		const readyHtml = await readySignedIn.text();
		expect(readyHtml).not.toContain('Continue to management CLI');
		expect(readyHtml).toContain('/organization-admin');
		expect(readyHtml).toContain('/people');
		expect(readyHtml).toContain('/me');

		// Expire the 15-minute step-up window on the stored session: read-only /me and /people stay 200.
		await harness.database
			.update(session)
			.set({ secondFactorAt: controlledSignInClock.now() - 16 * 60 * 1000 });
		expect((await harness.auth('/me')).status).toBe(200);
		expect((await harness.auth('/people')).status).toBe(200);
	} finally {
		await harness.close();
	}
});
