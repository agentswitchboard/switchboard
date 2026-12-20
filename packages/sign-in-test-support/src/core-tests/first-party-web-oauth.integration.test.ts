import { createHash } from 'node:crypto';

import { makeSignature } from 'better-auth/crypto';
import { eq } from 'drizzle-orm';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createFirstPartyWebFixture } from '#sign-in-test-support/core-tests/first-party-web-fixture';
import { storageCaseTime } from '#sign-in-test-support/storage-cases/storage-case-context';

import { createAuthBffService } from '../../../sign-in-core/src/better-auth/auth-bff-service';
import { createSignInHttpHandler } from '../../../sign-in-core/src/better-auth/sign-in-http-handler';
import { uuid7Schema } from '../../../sign-in-core/src/contracts/sign-in-platform';
import {
	organizationIdSchema,
	personIdSchema,
} from '../../../sign-in-core/src/storage/models/sign-in-store';
import {
	session,
	user,
	organization,
	member,
} from '../../../sign-in-core/src/storage/sign-in-schema';

const verifier = 'a'.repeat(43);
const challenge = createHash('sha256').update(verifier).digest('base64url');
function authorizePath(acr = 'urn:switchboard:2fa:passkey'): string {
	return (
		'/api/auth/oauth2/authorize?' +
		new URLSearchParams({
			client_id: 'app-web',
			response_type: 'code',
			redirect_uri: 'https://app.example.invalid/auth/callback',
			resource: 'https://app.example.invalid',
			scope: 'web:session',
			state: 'synthetic-state',
			code_challenge: challenge,
			code_challenge_method: 'S256',
			max_age: '300',
			acr_values: acr,
		}).toString()
	);
}

it('uses the native confidential PKCE grant on an old session, refuses TOTP for passkey-only and rechecks the bound requirement at redemption', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(storageCaseTime);
	const fixture = await createFirstPartyWebFixture();
	try {
		const bootstrap = await fixture.request('/api/auth/owner/bootstrap', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		});
		expect(bootstrap.status, await bootstrap.clone().text()).toBe(200);
		const authorization = await fixture.request(authorizePath());
		expect([302, 303]).toContain(authorization.status);
		const callback = new URL(authorization.headers.get('location') ?? 'https://invalid.invalid');
		expect(callback.origin).toBe('https://app.example.invalid');
		const code = z.string().min(1).parse(callback.searchParams.get('code'));
		const body = new URLSearchParams({
			grant_type: 'authorization_code',
			code,
			code_verifier: verifier,
			redirect_uri: 'https://app.example.invalid/auth/callback',
			resource: 'https://app.example.invalid',
		});
		const redeem = (secret: string): Promise<Response> =>
			fixture.request('/api/auth/oauth2/token', {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					authorization: 'Basic ' + Buffer.from(`app-web:${secret}`).toString('base64'),
				},
				body: body.toString(),
			});
		expect([400, 401]).toContain((await redeem('wrong-secret')).status);
		const token = await redeem(fixture.clientSecret);

		expect(token.status, await token.clone().text()).toBe(200);
		const payload = z.object({ access_token: z.string() }).parse(await token.json());
		const jwks = z
			.object({ keys: z.array(z.object({ kty: z.string() }).loose()) })
			.parse(await fixture.provider.api.getJwks());
		const verified = await jwtVerify(payload.access_token, createLocalJWKSet(jwks), {
			algorithms: ['ML-DSA-65'],
			issuer: fixture.configuration.configuration.issuer,
			audience: 'https://app.example.invalid',
			typ: 'at+jwt',
			currentDate: new Date(storageCaseTime),
		});
		expect(verified.payload).toMatchObject({
			sub: fixture.sub,
			sid: fixture.sid,
			aud: 'https://app.example.invalid',
			second_factor_at: storageCaseTime / 1000,
			second_factor_method: 'passkey',
		});
		expect(Number(verified.payload.exp) - Number(verified.payload.iat)).toBeLessThanOrEqual(300);
		await expect(
			jwtVerify(payload.access_token, createLocalJWKSet(jwks), {
				algorithms: ['ML-DSA-65'],
				audience: 'https://admin.example.invalid',
				currentDate: new Date(storageCaseTime),
			}),
		).rejects.toThrow();
		expect([400, 401]).toContain((await redeem(fixture.clientSecret)).status);
		const freshAuthorization = await fixture.request(authorizePath());
		const freshCode = new URL(
			freshAuthorization.headers.get('location') ?? 'https://invalid.invalid',
		).searchParams.get('code');
		expect(freshCode).not.toBeNull();
		const changedFactorBody = new URLSearchParams(body);
		changedFactorBody.set('code', String(freshCode));
		await fixture.database
			.update(session)
			.set({ secondFactorMethod: 'app' })
			.where(eq(session.id, fixture.sid));
		const changedFactor = await fixture.request('/api/auth/oauth2/token', {
			method: 'POST',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				authorization: 'Basic ' + Buffer.from(`app-web:${fixture.clientSecret}`).toString('base64'),
			},
			body: changedFactorBody.toString(),
		});
		expect(changedFactor.status).toBe(400);
		expect(await changedFactor.json()).not.toHaveProperty('access_token');
		const totpOnly = await fixture.request(authorizePath());
		expect(totpOnly.status).toBe(303);
		expect(totpOnly.headers.get('location')).toMatch(/^\/owner-ready\?authorize=/u);
		const any = await fixture.request(authorizePath('urn:switchboard:2fa:any'));
		expect(new URL(any.headers.get('location') ?? 'https://invalid.invalid').origin).toBe(
			'https://app.example.invalid',
		);
		body.set(
			'code',
			z
				.string()
				.parse(new URL(z.string().parse(any.headers.get('location'))).searchParams.get('code')),
		);
		const totpToken = await redeem(fixture.clientSecret);
		expect(totpToken.status).toBe(200);
		const totpPayload = z.object({ access_token: z.string() }).parse(await totpToken.json());
		expect(
			(
				await jwtVerify(totpPayload.access_token, createLocalJWKSet(jwks), {
					algorithms: ['ML-DSA-65'],
					issuer: fixture.configuration.configuration.issuer,
					audience: 'https://app.example.invalid',
					currentDate: new Date(storageCaseTime),
				})
			).payload.second_factor_method,
		).toBe('totp');
	} finally {
		fixture.close();
		vi.useRealTimers();
	}
});

it.each([0, -1000])(
	'binds fresh passkey time through code redemption (offset %i ms)',
	async (offset) => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(storageCaseTime);
		const fixture = await createFirstPartyWebFixture();
		try {
			expect(
				(
					await fixture.request('/api/auth/owner/bootstrap', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: '{}',
					})
				).status,
			).toBe(200);
			const path =
				authorizePath().replace('max_age=300', 'max_age=60') +
				'&min_auth_time=' +
				String(storageCaseTime / 1000);
			const response = await fixture.request(path);
			const code = z
				.string()
				.min(1)
				.parse(
					new URL(z.string().parse(response.headers.get('location'))).searchParams.get('code'),
				);
			await fixture.database
				.update(session)
				.set({ secondFactorAt: storageCaseTime + offset })
				.where(eq(session.id, fixture.sid));
			const token = await fixture.request('/api/auth/oauth2/token', {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					authorization:
						'Basic ' + Buffer.from('app-web:' + fixture.clientSecret).toString('base64'),
				},
				body: new URLSearchParams({
					grant_type: 'authorization_code',
					code,
					code_verifier: verifier,
					redirect_uri: 'https://app.example.invalid/auth/callback',
					resource: 'https://app.example.invalid',
				}).toString(),
			});
			if (offset === 0) {
				expect(token.status).toBe(200);
				expect(await token.json()).toHaveProperty('access_token');
			} else {
				expect(token.status).toBe(400);
				expect(await token.json()).not.toHaveProperty('access_token');
				const retry = await fixture.request(path);
				const location = z.string().parse(retry.headers.get('location'));
				expect(location).toMatch(/^\/owner-ready\?authorize=/u);
				const page = await fixture.request(location);
				expect(page.status).toBe(200);
				const html = await page.text();
				expect(html).toContain('&quot;passkeyOnlyStepUp&quot;:true');
				expect(html).toContain('&quot;factorPage&quot;:&quot;confirm&quot;');
				expect(html).toContain('&quot;hasEnrolledPasskey&quot;:false');
			}
		} finally {
			fixture.close();
			vi.useRealTimers();
		}
	},
);
it('revokes before end-session, clears a dead signed cookie, refuses malformed cookies and protects a different live sid', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(storageCaseTime);
	const fixture = await createFirstPartyWebFixture();
	try {
		const bff = createAuthBffService(fixture.configuration);
		const handle = { sid: uuid7Schema.parse(fixture.sid), sub: personIdSchema.parse(fixture.sub) };
		const verified = await bff.verifySession(handle);
		expect(verified).toMatchObject({
			ok: true,
			authSessionExpiresAtMs: storageCaseTime + 86_400_000,
		});
		const original = (
			await fixture.database.select().from(session).where(eq(session.id, fixture.sid))
		)[0];
		if (original === undefined) throw new Error('Missing original session');
		const otherSid = fixture.configuration.platform.ids.nextId();
		await fixture.database
			.insert(session)
			.values({ ...original, id: otherSid, token: 'other-live-session-token' });
		const revoked = await bff.revokeSession({
			...handle,
			postLogoutRedirectUri: 'https://app.example.invalid/signed-out',
		});
		if (!revoked.ok) throw new Error(JSON.stringify(revoked));
		expect(await bff.verifySession(handle)).toEqual({
			ok: false,
			refusal: { kind: 'session-revoked' },
		});
		const url = new URL(revoked.endSessionUrl);
		const cookieName = fixture.cookie.split('=')[0];
		const otherCookie = `${String(cookieName)}=${encodeURIComponent(`other-live-session-token.${await makeSignature('other-live-session-token', fixture.configuration.secret)}`)}`;
		const mismatched = await fixture.request(url.pathname + url.search, {
			headers: { cookie: otherCookie },
		});
		expect(mismatched.status).toBe(403);
		expect(mismatched.headers.has('set-cookie')).toBe(false);
		expect(
			await fixture.database
				.select({ id: session.id })
				.from(session)
				.where(eq(session.id, otherSid)),
		).toEqual([{ id: otherSid }]);
		const foreign = new URL(url);
		foreign.searchParams.set('post_logout_redirect_uri', 'https://evil.invalid');
		expect((await fixture.request(foreign.pathname + foreign.search)).status).toBe(403);
		const response = await fixture.request(url.pathname + url.search);
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe('https://app.example.invalid/signed-out');
		expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
		const malformed = await fixture.request(url.pathname + url.search, {
			headers: { cookie: `${String(cookieName)}=tampered` },
		});
		expect(malformed.status).toBe(403);
		expect(malformed.headers.has('set-cookie')).toBe(false);
		const absent = await fixture.request(url.pathname + url.search, { headers: { cookie: '' } });
		expect(absent.status).toBe(303);
	} finally {
		fixture.close();
		vi.useRealTimers();
	}
});

it('preserves People page offsets and explicit cross-organization candidate lookup through typed BFF actions', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(storageCaseTime);
	const fixture = await createFirstPartyWebFixture();
	try {
		const bff = createAuthBffService(fixture.configuration);
		const handle = { sid: uuid7Schema.parse(fixture.sid), sub: personIdSchema.parse(fixture.sub) };
		const current = (
			await fixture.database.select().from(session).where(eq(session.id, fixture.sid))
		)[0];
		if (current?.activeOrganizationId === null || current === undefined)
			throw new Error('Missing organization');
		const organizationId = organizationIdSchema.parse(current.activeOrganizationId);
		for (let index = 0; index < 50; index += 1) {
			const personId = fixture.configuration.platform.ids.nextId();
			await fixture.database.insert(user).values({
				id: personId,
				name: `Person ${String(index)}`,
				email: `person-${String(index)}@example.invalid`,
				emailVerified: true,
				createdAt: new Date(storageCaseTime),
				updatedAt: new Date(storageCaseTime),
			});
			await fixture.database.insert(member).values({
				id: fixture.configuration.platform.ids.nextId(),
				organizationId,
				userId: personId,
				role: 'member',
				createdAt: new Date(storageCaseTime),
			});
		}
		const page = await bff.executeOrganizationAction({
			...handle,
			action: { kind: 'people-list', organizationId, offset: 50 },
		});
		expect(page).toMatchObject({
			ok: true,
			action: 'people-list',
			payload: { kind: 'available', memberTotal: 51, nextOffset: null },
		});
		if (!page.ok || page.action !== 'people-list' || page.payload.kind !== 'available')
			throw new Error('Missing People page');
		expect(page.payload.members).toHaveLength(1);
		expect(
			await bff.executeOrganizationAction({
				...handle,
				action: {
					kind: 'person-membership',
					organizationId,
					email: 'storage-owner@example.invalid',
				},
			}),
		).toMatchObject({ ok: true, payload: { kind: 'member', role: 'owner' } });
		const otherOrganizationId = organizationIdSchema.parse(
			fixture.configuration.platform.ids.nextId(),
		);
		await fixture.database.insert(organization).values({
			id: otherOrganizationId,
			name: 'Other organization',
			slug: 'other-organization',
			createdAt: new Date(storageCaseTime),
			fleetState: 'ready',
		});
		await fixture.database.insert(member).values({
			id: fixture.configuration.platform.ids.nextId(),
			organizationId: otherOrganizationId,
			userId: fixture.sub,
			role: 'member',
			createdAt: new Date(storageCaseTime),
		});
		const candidate = await bff.executeOrganizationAction({
			...handle,
			action: {
				kind: 'workspace-member-candidate',
				organizationId: otherOrganizationId,
				email: 'storage-owner@example.invalid',
			},
		});
		expect(candidate).toMatchObject({
			ok: true,
			action: 'workspace-member-candidate',
			payload: { kind: 'candidate', candidate: { personId: fixture.sub } },
		});
		expect(
			(await fixture.database.select().from(session).where(eq(session.id, fixture.sid)))[0]
				?.activeOrganizationId,
		).toBe(organizationId);
	} finally {
		fixture.close();
		vi.useRealTimers();
	}
});

it('refuses release when the bound passkey confirmation changes after token claims and pre-sign validation have read it', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(storageCaseTime);
	const fixture = await createFirstPartyWebFixture();
	try {
		expect(
			(
				await fixture.request('/api/auth/owner/bootstrap', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: '{}',
				})
			).status,
		).toBe(200);
		const authorization = await fixture.request(authorizePath());
		const code = new URL(z.string().parse(authorization.headers.get('location'))).searchParams.get(
			'code',
		);
		let reads = 0;
		const handler = createSignInHttpHandler({
			...fixture.configuration,
			store: {
				...fixture.configuration.store,
				factors: {
					...fixture.configuration.store.factors,
					readSession: async (...input) => {
						const result = await fixture.configuration.store.factors.readSession(...input);
						reads += 1;
						if (reads === 2)
							await fixture.database
								.update(session)
								.set({ secondFactorMethod: 'app' })
								.where(eq(session.id, fixture.sid));
						return result;
					},
				},
			},
		});
		const response = await handler(
			new Request(fixture.configuration.configuration.issuer + '/api/auth/oauth2/token', {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					authorization:
						'Basic ' + Buffer.from(`app-web:${fixture.clientSecret}`).toString('base64'),
				},
				body: new URLSearchParams({
					grant_type: 'authorization_code',
					code: z.string().parse(code),
					code_verifier: verifier,
					redirect_uri: 'https://app.example.invalid/auth/callback',
					resource: 'https://app.example.invalid',
				}).toString(),
			}),
		);
		expect(reads).toBeGreaterThanOrEqual(2);
		expect(response.status).toBe(400);
		expect(await response.json()).not.toHaveProperty('access_token');
	} finally {
		fixture.close();
		vi.useRealTimers();
	}
});

it('preserves native invitation, acceptance, active-choice and removal payloads through the closed organization BFF', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(storageCaseTime);
	const fixture = await createFirstPartyWebFixture();
	try {
		const bff = createAuthBffService(fixture.configuration);
		const owner = { sid: uuid7Schema.parse(fixture.sid), sub: personIdSchema.parse(fixture.sub) };
		const current = (
			await fixture.database.select().from(session).where(eq(session.id, fixture.sid))
		)[0];
		if (current === undefined) throw new Error('Missing session');
		const organizationId = organizationIdSchema.parse(current.activeOrganizationId);
		expect(
			await bff.executeOrganizationAction({ ...owner, action: { kind: 'self-context' } }),
		).toMatchObject({ ok: true });
		expect(
			await bff.executeOrganizationAction({
				...owner,
				action: { kind: 'set-active', organizationId },
			}),
		).toMatchObject({ ok: true, action: 'set-active', payload: { id: organizationId } });
		const invite = await bff.executeOrganizationAction({
			...owner,
			action: {
				kind: 'invite-member',
				organizationId,
				email: 'invited@example.invalid',
				role: 'member',
			},
		});
		if (!invite.ok || invite.action !== 'invite-member') throw new Error(JSON.stringify(invite));
		expect(invite.payload).toMatchObject({
			organizationId,
			email: 'invited@example.invalid',
			status: 'pending',
		});
		const cancel = await bff.executeOrganizationAction({
			...owner,
			action: {
				kind: 'cancel-invitation',
				organizationId,
				invitationId: uuid7Schema.parse(invite.payload.id),
			},
		});
		expect(cancel).toMatchObject({
			ok: true,
			action: 'cancel-invitation',
			payload: { status: 'canceled' },
		});
		const invited = await bff.executeOrganizationAction({
			...owner,
			action: {
				kind: 'invite-member',
				organizationId,
				email: 'accepted@example.invalid',
				role: 'member',
			},
		});
		if (!invited.ok || invited.action !== 'invite-member') throw new Error(JSON.stringify(invited));
		const sub = personIdSchema.parse(fixture.configuration.platform.ids.nextId());
		const sid = uuid7Schema.parse(fixture.configuration.platform.ids.nextId());
		await fixture.database.insert(user).values({
			id: sub,
			name: 'Invited fixture',
			email: 'accepted@example.invalid',
			emailVerified: true,
			createdAt: new Date(storageCaseTime),
			updatedAt: new Date(storageCaseTime),
			twoFactorEnabled: true,
			secondFactorSetAt: storageCaseTime,
		});
		await fixture.database
			.insert(session)
			.values({ ...current, id: sid, userId: sub, token: 'invited-person-session' });
		const accepted = await bff.executeOrganizationAction({
			sid,
			sub,
			action: { kind: 'accept-invitation', invitationId: uuid7Schema.parse(invited.payload.id) },
		});
		expect(accepted).toMatchObject({
			ok: true,
			action: 'accept-invitation',
			payload: {
				invitation: { status: 'accepted' },
				member: { userId: sub, organizationId, role: 'member' },
			},
		});
		const removed = await bff.executeOrganizationAction({
			...owner,
			action: {
				kind: 'remove-member',
				organizationId,
				memberIdOrEmail: 'accepted@example.invalid',
			},
		});
		expect(removed).toMatchObject({
			ok: true,
			action: 'remove-member',
			payload: { member: { userId: sub, organizationId } },
		});
		expect(await bff.verifySession({ sid, sub })).toMatchObject({
			ok: false,
			refusal: { kind: 'not-member' },
		});
	} finally {
		fixture.close();
		vi.useRealTimers();
	}
});
