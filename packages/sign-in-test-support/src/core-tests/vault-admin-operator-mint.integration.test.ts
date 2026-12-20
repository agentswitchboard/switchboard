import {
	createVaultAdminOperatorTokenVerifier,
	type VaultAdminAction,
	type VaultAdminExpectedScope,
} from '@agent-collaboration/tool-access/contracts';
import { eq, sql } from 'drizzle-orm';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { expect, it, vi } from 'vitest';

import { createFirstPartyWebFixture } from '#sign-in-test-support/core-tests/first-party-web-fixture';
import { storageCaseTime } from '#sign-in-test-support/storage-cases/storage-case-context';
import { fixtureSigning } from '#sign-in-test-support/storage-cases/storage-signing';

import { readSignInJwksResponse } from '../../../sign-in-core/src/better-auth/sign-in-jwks-response';
import { createVaultAdminOperatorTokenIssuer } from '../../../sign-in-core/src/better-auth/vault-admin-operator-issuer';
import { signInConfigurationSchema } from '../../../sign-in-core/src/contracts/deployment-configuration';
import { epochMillisecondsSchema } from '../../../sign-in-core/src/contracts/sign-in-platform';
import { session, signInAudit, user } from '../../../sign-in-core/src/storage/sign-in-schema';
import { createSignInStore } from '../../../sign-in-core/src/storage/sign-in-store';

const issuer = 'https://auth.example.invalid';
const audience = 'https://vault-ops.example.invalid';

it('signs all six operator scopes with the published key and releases only audited mints', async (): Promise<void> => {
	vi.useFakeTimers({ toFake: ['Date'] });
	let now = storageCaseTime + 17_450;
	vi.setSystemTime(now);
	const fixture = await createFirstPartyWebFixture();
	try {
		// This SQLite fixture starts with a confirmed session. The host suite performs WebAuthn.
		const { sub, sid, database } = fixture;
		const organizationId = fixture.configuration.platform.ids.nextId();
		const configuration = signInConfigurationSchema.parse({
			...fixture.configuration.configuration,
			issuer,
			turnstile: { kind: 'deployed', siteKey: 'fixture' },
			vaultAdminOperator: { allowedPersonIds: [sub], allowedAudiences: [audience] },
		});
		const log = vi.fn();
		const platform = {
			...fixture.configuration.platform,
			log,
			clock: { now: () => epochMillisecondsSchema.parse(now) },
		};
		const store = createSignInStore({
			openDatabase: fixture.configuration.openDatabase,
			platform,
			ownerEmail: configuration.ownerEmail,
		});
		const updated = { ...fixture.configuration, configuration, platform, store };
		const http = { ...updated, ...fixtureSigning(updated) };
		const { mintVaultAdminOperatorToken: mint } = createVaultAdminOperatorTokenIssuer(http);
		const jwksUrl = new URL('/api/auth/jwks', issuer);
		const verifier = createVaultAdminOperatorTokenVerifier({
			issuer,
			audience,
			allowedPersonIds: [sub],
			now: () => now,
			jwksUrl,
			jwksFetch: async (url) => {
				expect(url).toBe(jwksUrl.href);
				return readSignInJwksResponse(http);
			},
		});
		const base = { sub, sid, audience };
		const issuedAt = Math.floor(now / 1000);
		const stampedAt = Math.floor(storageCaseTime / 1000);
		expect(stampedAt).toBeLessThan(issuedAt);
		async function verifyAction(action: VaultAdminAction): Promise<void> {
			const scope: VaultAdminExpectedScope =
				action === 'can_retire_root' ? { action } : { action, organizationId };
			const result = await mint({ ...base, ...scope });
			if (!result.ok) throw new Error(`${action} refused: ${result.refusal.kind}`);
			const mutation = action !== 'inspect' && action !== 'can_retire_root';
			const organization = action === 'can_retire_root' ? null : organizationId;
			expect(decodeProtectedHeader(result.token)).toMatchObject({
				typ: 'at+jwt',
				alg: 'ML-DSA-65',
			});
			expect(decodeJwt(result.token)).toEqual({
				iss: issuer,
				aud: audience,
				token_profile: 'vault-admin-operator',
				sub,
				iat: issuedAt,
				exp: (mutation ? stampedAt : issuedAt) + 300,
				jti: result.jti,
				vault_action: action,
				...(organization === null ? {} : { organization_id: organization }),
				...(mutation ? { second_factor_method: 'passkey', second_factor_at: stampedAt } : {}),
			});
			expect(await verifier.verify(result.token, scope)).toEqual({
				kind: 'verified',
				proof: {
					personId: sub,
					action,
					organizationId: organization,
					jti: result.jti,
					issuedAt,
					expiresAt: (mutation ? stampedAt : issuedAt) + 300,
					secondFactorAt: mutation ? stampedAt : null,
				},
			});
			const row = {
				id: `${result.jti}:vault-admin-operator-mint`,
				kind: 'vault-admin-operator-mint',
				organizationId: organization,
				actorUserId: sub,
				requestId: result.jti,
				phase: 'minted',
				changeKind: action,
				targetId: audience,
				at: now,
			};
			expect(await store.operatorTokens.readByJti(result.jti)).toEqual({
				kind: 'available',
				value: row,
			});
			const rows = await database
				.select()
				.from(signInAudit)
				.where(eq(signInAudit.requestId, result.jti));
			expect(JSON.stringify([rows, log.mock.calls]).includes(result.token)).toBe(false);
			expect(rows).toEqual([row]);
		}
		// The first issuance creates the provider key used for the remaining scopes.
		await verifyAction('inspect');
		await verifyAction('initialize');
		await verifyAction('rotate');
		await verifyAction('sweep');
		await verifyAction('retire');
		await verifyAction('can_retire_root');
		const request = { ...base, action: 'rotate', organizationId } as const;
		now = storageCaseTime + 60_000;
		vi.setSystemTime(now);
		const boundary = await mint(request);
		if (!boundary.ok) throw new Error(boundary.refusal.kind);
		expect((await verifier.verify(boundary.token, request)).kind).toBe('verified');
		now += 1;
		vi.setSystemTime(now);
		expect(await mint(request)).toEqual({
			ok: false,
			refusal: {
				kind: 'second-factor-required',
				maxAgeSeconds: 60,
				acr: 'urn:switchboard:2fa:passkey',
			},
		});
		const read = { ...base, organizationId, action: 'inspect' } as const;
		database.run(
			sql`CREATE TRIGGER refuse_operator_audit BEFORE INSERT ON sign_in_audit BEGIN SELECT RAISE(ABORT, 'controlled audit failure'); END`,
		);
		expect(await mint(read)).toEqual({ ok: false, refusal: { kind: 'unavailable' } });
		await database.update(user).set({ emailVerified: false }).where(eq(user.id, sub));
		expect(await mint(read)).toEqual({ ok: false, refusal: { kind: 'session-revoked' } });
		await database
			.update(session)
			.set({ expiresAt: new Date(now) })
			.where(eq(session.id, sid));
		expect(await mint(read)).toEqual({ ok: false, refusal: { kind: 'session-expired' } });
		await database.delete(session).where(eq(session.id, sid));
		expect(await mint(read)).toEqual({ ok: false, refusal: { kind: 'session-revoked' } });
		expect(
			await database
				.select()
				.from(signInAudit)
				.where(eq(signInAudit.kind, 'vault-admin-operator-mint')),
		).toHaveLength(7);
	} finally {
		fixture.close();
		vi.useRealTimers();
	}
});
