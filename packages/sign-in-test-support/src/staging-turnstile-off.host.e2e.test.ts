import { expect, it } from 'vitest';
import { z } from 'zod';

import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';

const stagedIssuer = 'https://sign-in.proof.workers.dev';
const productionShapedIssuer = 'https://auth.example.invalid';
const challengeOrigin = 'https://challenges.cloudflare.com';
const socialStartSchema = z.object({ url: z.url() });
const passkeyStartSchema = z.object({ challenge: z.string().min(1), rpId: z.string() });
const turnstileModes = ['disabled-for-staging', 'deployed'] as const;
const hostCases = (['node', 'cloudflare'] as const).flatMap((host) =>
	turnstileModes.map((kind) => [host, kind] as const),
);

async function expectMissingCaptcha(response: Response): Promise<void> {
	expect(response.status).toBe(400);
	expect(await response.json()).toMatchObject({ code: 'MISSING_RESPONSE' });
}

it.each(hostCases)(
	'%s serves the sign-in starts and CSP for %s',
	async (host, kind): Promise<void> => {
		const harness = await startLocalAuthHarness({
			host,
			turnstile: { kind, issuer: stagedIssuer },
			turnstileSecret: kind === 'deployed' ? 'published-test' : 'missing',
		});
		try {
			const page = await harness.auth('/sign-in');
			expect(page.status).toBe(200);
			const csp = page.headers.get('content-security-policy');
			expect(csp).toBeTruthy();
			expect(csp?.includes(challengeOrigin)).toBe(kind === 'deployed');

			const social = await harness.auth('/api/auth/sign-in/social', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: stagedIssuer },
				body: JSON.stringify({
					provider: 'google',
					callbackURL: new URL('/owner-ready', stagedIssuer).toString(),
				}),
			});
			const passkey = await harness.auth('/api/auth/passkey/generate-authenticate-options');
			if (kind === 'deployed') {
				await expectMissingCaptcha(social);
				await expectMissingCaptcha(passkey);
			} else {
				expect(social.status).toBe(200);
				const authorizationUrl = new URL(socialStartSchema.parse(await social.json()).url);
				const callback = harness.providerCallback(
					'google',
					authorizationUrl,
					'owner@example.invalid',
					true,
				);
				expect(callback.origin).toBe(stagedIssuer);

				expect(passkey.status).toBe(200);
				expect(passkeyStartSchema.parse(await passkey.json()).rpId).toBe(
					new URL(stagedIssuer).hostname,
				);
			}
			expect(harness.turnstile.requests()).toEqual([]);
		} finally {
			await harness.close();
		}
	},
);

it.each(turnstileModes)(
	'the Worker checks the production-shaped binding at load in %s mode',
	async (kind): Promise<void> => {
		const harness = await startLocalAuthHarness({
			host: 'cloudflare',
			turnstile: { kind, issuer: productionShapedIssuer },
			uninitializedSigningKeys: kind === 'disabled-for-staging',
			turnstileSecret: 'published-test',
		});
		try {
			const response = await harness.auth('/sign-in');
			expect(response.status).toBe(kind === 'deployed' ? 200 : 503);
			if (kind === 'disabled-for-staging') {
				expect(await response.json()).toEqual({ error: 'sign-in-unavailable' });
			}
		} finally {
			await harness.close();
		}
	},
);

it('a deployed Worker with a missing Turnstile secret still starts and refuses sign-in', async () => {
	const harness = await startLocalAuthHarness({
		host: 'cloudflare',
		turnstile: { kind: 'deployed', issuer: stagedIssuer },
		turnstileSecret: 'missing',
	});
	try {
		expect((await harness.auth('/sign-in')).status).toBe(200);
		const response = await harness.auth('/api/auth/passkey/generate-authenticate-options');
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({ code: 'UNKNOWN_ERROR' });
	} finally {
		await harness.close();
	}
});
