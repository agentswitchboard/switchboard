import { createHash, randomBytes } from 'node:crypto';

import { member, oauthClient, session } from '@agent-collaboration/sign-in-core';
import { and, eq } from 'drizzle-orm';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { signingAdmin } from '#sign-in-test-support/signing-keys/admin-harness';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { signInConfirmedPeopleBrowser } from '#sign-in-test-support/test-fixtures/people-browser-login';
import {
	personConfirmationProbeHeader,
	personConfirmationProbeSchema,
	personConfirmationObservationSchema,
	type PersonConfirmationProbe,
} from '#sign-in-test-support/test-fixtures/person-confirmation-proof';

useControlledSignInClock();
type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;
const clientSchema = z.strictObject({ clientId: z.string(), clientSecret: z.string() });
type Client = z.infer<typeof clientSchema>;

async function createConfidentialCaller(harness: Harness): Promise<Client> {
	const response = await harness.auth('/__auth-proof/introspection-client', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ kind: 'create' }),
	});
	expect(response.status).toBe(200);
	const client = clientSchema.parse(await response.json());
	const [registered] = await harness.database
		.select({ method: oauthClient.tokenEndpointAuthMethod, disabled: oauthClient.disabled })
		.from(oauthClient)
		.where(eq(oauthClient.clientId, client.clientId));
	expect(registered).toEqual({ method: 'client_secret_basic', disabled: false });
	return client;
}

function introspect(
	harness: Harness,
	token: string,
	authentication?: {
		readonly authorization?: string;
		readonly clientId?: string;
		readonly confirmationProbe?: PersonConfirmationProbe;
		readonly verificationHold?: string;
	},
): Promise<Response> {
	return harness.auth('/api/auth/oauth2/introspect', {
		method: 'POST',
		headers: {
			'content-type': 'application/x-www-form-urlencoded',
			...(authentication?.authorization === undefined
				? {}
				: { authorization: authentication.authorization }),
			...(authentication?.verificationHold === undefined
				? {}
				: { 'x-auth-proof-hold-verified-token': authentication.verificationHold }),
			...(authentication?.confirmationProbe === undefined
				? {}
				: { [personConfirmationProbeHeader]: JSON.stringify(authentication.confirmationProbe) }),
		},
		body: new URLSearchParams({
			token,
			...(authentication?.clientId === undefined ? {} : { client_id: authentication.clientId }),
		}),
	});
}
function credentials(client: Client): { readonly authorization: string } {
	return { authorization: `Basic ${btoa(`${client.clientId}:${client.clientSecret}`)}` };
}
async function expectClientRefused(response: Response): Promise<void> {
	expect(response.status).toBe(401);
	const body = z.record(z.string(), z.unknown()).parse(await response.json());
	expect(body.error).toBe('invalid_client');
	for (const claim of ['active', 'sub', 'sid', 'aud', 'exp', 'checkedAt', 'email'])
		expect(body).not.toHaveProperty(claim);
}

describe('real client-authenticated Person introspection', () => {
	it('takes checkedAt at the first real confirmation read, after provider work and before later awaited work', async () => {
		const harness = await startLocalAuthHarness();
		let sessionId: string | undefined;
		try {
			const token = await harness.ownerToken();
			const claims = z.object({ sid: z.uuidv7() }).parse(decodeJwt(token));
			sessionId = claims.sid;
			const client = await createConfidentialCaller(harness);
			const armed = await harness.auth(`/__auth-proof/confirmation-hold/arm?key=${sessionId}`, {
				method: 'POST',
			});
			expect(armed.status).toBe(200);
			const pending = introspect(harness, token, {
				...credentials(client),
				confirmationProbe: personConfirmationProbeSchema.parse({
					sessionId,
					advanceBeforeReadMilliseconds: 10_000,
				}),
			});
			const entered = await harness.auth(
				`/__auth-proof/confirmation-hold/entered?key=${sessionId}`,
			);
			expect(entered.status).toBe(200);
			const firstRead = personConfirmationObservationSchema.parse(await entered.json());
			expect(firstRead.sessionId).toBe(sessionId);
			expect(firstRead.checkedAt).toBe(controlledSignInClock.now() + 10_000);
			const moved = await harness.auth('/__auth-proof/set-clock', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ milliseconds: firstRead.checkedAt + 60_000 }),
			});
			expect(moved.status).toBe(200);
			const released = await harness.auth(
				`/__auth-proof/confirmation-hold/release?key=${sessionId}`,
				{ method: 'POST' },
			);
			expect(released.status).toBe(200);
			const active = await pending;
			expect(active.status).toBe(200);
			expect(await active.json()).toMatchObject({
				active: true,
				sid: sessionId,
				checkedAt: firstRead.checkedAt,
			});
		} finally {
			if (sessionId !== undefined)
				await harness.auth(`/__auth-proof/confirmation-hold/release?key=${sessionId}`, {
					method: 'POST',
				});
			await harness.close();
		}
	});
	it('refuses missing credentials, the wrong secret, a public client and a disabled confidential client without identity claims', async () => {
		const harness = await startLocalAuthHarness();
		try {
			const token = await harness.ownerToken();
			const client = await createConfidentialCaller(harness);
			await expectClientRefused(await introspect(harness, token));
			await expectClientRefused(
				await introspect(
					harness,
					token,
					credentials({ ...client, clientSecret: 'incorrect-client-secret' }),
				),
			);
			await expectClientRefused(
				await introspect(harness, token, { clientId: harness.target.ownerCliClientId }),
			);
			const disabled = await harness.auth('/__auth-proof/introspection-client', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ kind: 'disable', clientId: client.clientId }),
			});
			expect(disabled.status).toBe(200);
			expect(
				await harness.database
					.select({ disabled: oauthClient.disabled })
					.from(oauthClient)
					.where(eq(oauthClient.clientId, client.clientId)),
			).toEqual([{ disabled: true }]);
			await expectClientRefused(await introspect(harness, token, credentials(client)));
		} finally {
			await harness.close();
		}
	});

	it.each(['revoked-session', 'removed-person', 'expired-token'])(
		'returns active then privacy-preserving inactive after %s',
		async (change) => {
			const harness = await startLocalAuthHarness();
			try {
				const token = await harness.ownerToken();
				const claims = z
					.object({
						sub: z.uuidv7(),
						sid: z.uuidv7(),
						organization_id: z.uuidv7(),
						exp: z.number().int(),
					})
					.parse(decodeJwt(token));
				const client = await createConfidentialCaller(harness);
				const active = await introspect(harness, token, credentials(client));
				expect(active.status).toBe(200);
				expect(await active.json()).toMatchObject({
					active: true,
					sub: claims.sub,
					sid: claims.sid,
					aud: harness.target.managementAudience,
					exp: claims.exp,
					checkedAt: controlledSignInClock.now(),
				});
				if (change === 'revoked-session')
					await harness.database.delete(session).where(eq(session.id, claims.sid));
				else if (change === 'removed-person')
					await harness.database
						.delete(member)
						.where(
							and(eq(member.userId, claims.sub), eq(member.organizationId, claims.organization_id)),
						);
				else {
					const advanced = await harness.auth('/__auth-proof/set-clock', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ milliseconds: claims.exp * 1000 + 1 }),
					});
					expect(advanced.status).toBe(200);
				}
				const inactive = await introspect(harness, token, credentials(client));
				expect(inactive.status).toBe(200);
				expect(await inactive.json()).toEqual({ active: false });
			} finally {
				await harness.close();
			}
		},
	);
});

/** Exercise the issuer's code exchange without creating a CLI credential file. */
async function issueManagementToken(harness: Harness): Promise<string> {
	await signInConfirmedPeopleBrowser({ harness, email: 'owner@example.invalid' });
	await ensureLocalOwnerOrganization(harness);
	const bootstrap = await harness.auth('/api/auth/owner/bootstrap', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{}',
	});
	expect(bootstrap.status).toBe(200);
	const verifier = randomBytes(32).toString('base64url');
	const client = {
		client_id: harness.target.ownerCliClientId,
		redirect_uri: harness.target.ownerCliRedirectUri,
		resource: harness.target.managementAudience,
	};
	const query = new URLSearchParams({
		...client,
		response_type: 'code',
		scope: 'tool-portal:management',
		state: 'introspection-proof',
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256',
	});
	const authorization = await harness.auth('/api/auth/oauth2/authorize?' + query.toString(), {
		headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' },
	});
	expect(authorization.status).toBe(302);
	const callback = new URL(z.url().parse(authorization.headers.get('location')));
	expect(callback.origin + callback.pathname).toBe(client.redirect_uri);
	expect(callback.searchParams.get('state')).toBe(query.get('state'));
	expect(callback.searchParams.get('iss')).toBe(harness.issuer);
	const exchange = await harness.auth('/api/auth/oauth2/token', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			...client,
			grant_type: 'authorization_code',
			code: z.string().min(1).parse(callback.searchParams.get('code')),
			code_verifier: verifier,
		}),
	});
	expect(exchange.status).toBe(200);
	return z.object({ access_token: z.string().min(1) }).parse(await exchange.json()).access_token;
}

it('V12 refuses revoked management credentials immediately on introspection', async () => {
	const harness = await startLocalAuthHarness();
	try {
		const token = await issueManagementToken(harness);
		const header = decodeProtectedHeader(token);
		expect(header.alg).toBe('ML-DSA-65');
		const kid = z.uuidv7().parse(header.kid);
		const client = await createConfidentialCaller(harness);
		const authentication = credentials(client);
		async function checkFormTokens(active: boolean): Promise<void> {
			for (const prefix of ['', 'Bearer ', 'DPoP ']) {
				const response = await introspect(harness, prefix + token, authentication);
				expect(response.status).toBe(200);
				const body: unknown = await response.json();
				if (active) expect(body).toMatchObject({ active: true });
				else expect(body).toEqual({ active: false });
			}
		}
		await checkFormTokens(true);
		const json = await harness.auth('/api/auth/oauth2/introspect', {
			method: 'POST',
			headers: { ...authentication, 'content-type': 'application/json' },
			body: JSON.stringify({ token }),
		});
		await json.arrayBuffer();
		expect(json.status).toBe(415);
		const admin = signingAdmin(harness);
		// A fresh request can reject a missing key in the provider itself.
		// Revoke during a verified request to exercise the release check independently.
		const hold = '/__auth-proof/hold/';
		const arm = await harness.auth(hold + 'arm?key=' + kid, { method: 'POST' });
		expect(arm.status).toBe(200);
		const pending = introspect(harness, token, { ...authentication, verificationHold: kid });
		let released: Response;
		try {
			const entered = await harness.auth(hold + 'entered?key=' + kid);
			expect(await entered.json()).toEqual({ point: 'provider-signature-verified' });
			expect(
				await admin.revoke({ opId: '019f0000-0000-7000-8000-000000000031', expectedGen: 1, kid }),
			).toMatchObject({ kind: 'committed' });
		} finally {
			await harness.auth(hold + 'release?key=' + kid, { method: 'POST' });
			released = await pending;
		}
		expect(released.status).toBe(200);
		expect(await released.json()).toEqual({ active: false });
		await checkFormTokens(false);
	} finally {
		await harness.close();
	}
});
