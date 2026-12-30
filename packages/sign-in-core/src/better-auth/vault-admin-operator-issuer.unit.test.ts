import { readFile } from 'node:fs/promises';

import * as toolAccess from '@agent-collaboration/tool-access/contracts';
import type { VaultAdminOperatorTokenClaims } from '@agent-collaboration/tool-access/contracts';
import { expect, it, vi, type Mock } from 'vitest';

import type { SignInHttpConfiguration } from '#sign-in-core/better-auth/sign-in-http-handler';
import {
	createVaultAdminOperatorTokenIssuer,
	decideVaultAdminOperatorClaims,
	type VaultAdminOperatorTokenIssuer,
	vaultAdminOperatorMintRefusalSchema,
	vaultAdminOperatorMintRefusalStatus,
	vaultAdminOperatorMintRequestSchema,
	vaultAdminOperatorMintResultSchema,
} from '#sign-in-core/better-auth/vault-admin-operator-issuer';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import { secondFactorConfirmationSchema } from '#sign-in-core/second-factors/second-factor-step-up';
import { liveOwnerSessionSchema } from '#sign-in-core/storage/models/person-session-records';
import type { SignInStore } from '#sign-in-core/storage/models/sign-in-store';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';

it('re-exports the shared mint schemas and status function by identity', (): void => {
	expect(vaultAdminOperatorMintRequestSchema).toBe(toolAccess.vaultAdminOperatorMintRequestSchema);
	expect(vaultAdminOperatorMintRefusalSchema).toBe(toolAccess.vaultAdminOperatorMintRefusalSchema);
	expect(vaultAdminOperatorMintRefusalStatus).toBe(toolAccess.vaultAdminOperatorMintRefusalStatus);
	expect(vaultAdminOperatorMintResultSchema).toBe(toolAccess.vaultAdminOperatorMintResultSchema);
});

it('checks source token absence for local passkey age and ACR declarations', async (): Promise<void> => {
	const source = await readFile(
		new URL('./vault-admin-operator-issuer.ts', import.meta.url),
		'utf8',
	);
	expect(source).not.toMatch(/\bconst\s+vaultAdminOperatorIssuancePasskeyMaxAgeSeconds\b/u);
	expect(source).not.toMatch(/\bconst\s+(?:passkeyAcr|vaultAdminOperatorPasskeyAcr)\b/u);
});

const issuer = 'https://auth.example.invalid';
const audience = 'https://vault-ops.example.invalid';
const sub = '019f0000-0000-7000-8000-00000000d241';
const sid = '019f0000-0000-7000-8000-00000000d240';
const organizationId = '019f0000-0000-7000-8000-00000000d242';
const jti = '019f0000-0000-7000-8000-00000000d243';

const configuration = {
	issuer,
	mode: 'private',
	ownerEmail: 'owner@example.invalid',
	toolPortalOrigin: issuer,
	managementAudience: issuer + '/management',
	centralIdentityAudience: issuer + '/identity',
	centralAdminAudience: issuer + '/fleet',
	centralWebLinkAudience: 'central-ws-web',
	centralCliLinkAudience: 'central-ws-cli',
	centralWebSocketOrigin: 'wss://auth.example.invalid',
	centralPublicOrigin: issuer,
	adminPageClientId: 'fixture-page',
	ownerFleetCliClientId: 'fixture-fleet',
	ownerCliClientId: 'fixture-owner',
	ownerCliRedirectUri: 'http://127.0.0.1/callback',
	organizationStatementLifetimeSeconds: 10_368_000,
	organizationIds: [organizationId],
	turnstile: { kind: 'deployed', siteKey: 'fixture' },
	vaultAdminOperator: { allowedPersonIds: [sub], allowedAudiences: [audience] },
};
const nowMs = 1_893_456_017_450;
const stampedAt = nowMs - 17_450;
const base = { sid, sub, audience };
const request = { ...base, action: 'rotate', organizationId } as const;
const passkeyRequired = {
	ok: false,
	refusal: {
		kind: 'second-factor-required',
		maxAgeSeconds: 60,
		acr: 'urn:switchboard:2fa:passkey',
	},
} as const;
const unavailable = { ok: false, refusal: { kind: 'unavailable' } } as const;
const storeFailure = { kind: 'store-unavailable', reason: 'database-error' } as const;
const syntheticToken = 'synthetic.signed.token';

function unexpected(): never {
	throw new Error('Unexpected platform access');
}

interface IssuerFixture {
	readonly mint: VaultAdminOperatorTokenIssuer['mintVaultAdminOperatorToken'];
	readonly allow: Mock<SignInPlatform['requestLimiter']['allow']>;
	readonly log: Mock<SignInPlatform['log']>;
	readonly openDatabase: Mock<typeof unexpected>;
	readonly readStatus: Mock<SignInStore['persons']['readPersonSessionWithStatus']>;
	readonly readFactor: Mock<SignInStore['factors']['readSession']>;
	readonly recordMint: Mock<SignInStore['operatorTokens']['recordMint']>;
	readonly signClaims: Mock<(claims: VaultAdminOperatorTokenClaims) => Promise<string>>;
}

function issuerFixture(enabled = true): IssuerFixture {
	const allow = vi
		.fn<SignInPlatform['requestLimiter']['allow']>()
		.mockResolvedValue({ kind: 'allowed' });
	const log = vi.fn<SignInPlatform['log']>();
	const platform: SignInPlatform = {
		requestLimiter: { allow },
		log,
		ids: { nextId: () => uuid7Schema.parse(jti) },
		clock: { now: () => epochMillisecondsSchema.parse(nowMs) },
		crypto: {
			getRandomValues: unexpected,
			subtle: {
				digest: unexpected,
				generateKey: unexpected,
				exportKey: unexpected,
				importKey: unexpected,
				deriveKey: unexpected,
				encrypt: unexpected,
				decrypt: unexpected,
				sign: unexpected,
			},
		},
		deadlines: { start: unexpected },
		runAtomically: unexpected,
		centralClient: {
			readStatementDigest: unexpected,
			pushAuthorizationRevision: unexpected,
			provisionOrganization: unexpected,
		},
	};
	const parsed = signInConfigurationSchema.parse({
		...configuration,
		vaultAdminOperator: enabled ? configuration.vaultAdminOperator : undefined,
	});
	const openDatabase = vi.fn(unexpected);
	const store = createSignInStore({ openDatabase, platform, ownerEmail: parsed.ownerEmail });
	const createdAt = new Date(stampedAt);
	const current = liveOwnerSessionSchema.parse({
		user: {
			id: sub,
			name: 'Operator',
			email: parsed.ownerEmail,
			emailVerified: true,
			image: null,
			createdAt,
			updatedAt: createdAt,
		},
		session: {
			id: sid,
			userId: sub,
			token: 'fixture',
			activeOrganizationId: null,
			expiresAt: new Date(nowMs + 1000),
			ipAddress: null,
			userAgent: null,
			createdAt,
			updatedAt: createdAt,
		},
	});
	const readStatus = vi
		.fn<SignInStore['persons']['readPersonSessionWithStatus']>()
		.mockResolvedValue({ kind: 'available', value: { kind: 'live', current } });
	const readFactor = vi.fn<SignInStore['factors']['readSession']>().mockResolvedValue({
		kind: 'available',
		value: {
			confirmation: secondFactorConfirmationSchema.parse({
				kind: 'confirmed',
				method: 'passkey',
				at: stampedAt,
			}),
			enrollment: { kind: 'enrolled', setAt: null },
		},
	});
	const recordMint = vi
		.fn<SignInStore['operatorTokens']['recordMint']>()
		.mockResolvedValue({ kind: 'available', value: undefined });
	const signClaims = vi
		.fn<(claims: VaultAdminOperatorTokenClaims) => Promise<string>>()
		.mockResolvedValue(syntheticToken);
	const provider = { clientId: 'fixture', clientSecret: 'fixture' };
	const http: SignInHttpConfiguration = {
		platform,
		configuration: parsed,
		openDatabase,
		store: {
			...store,
			persons: { ...store.persons, readPersonSessionWithStatus: readStatus },
			factors: { ...store.factors, readSession: readFactor },
			operatorTokens: { ...store.operatorTokens, recordMint },
		},
		secret: 'fixture'.repeat(6),
		google: provider,
		github: provider,
		turnstileSecret: { kind: 'missing' },
	};
	const { mintVaultAdminOperatorToken: mint } = createVaultAdminOperatorTokenIssuer(http, {
		signClaims,
	});
	return { mint, allow, openDatabase, readStatus, readFactor, signClaims, recordMint, log };
}

it.each([
	{ name: 'disabled issuance', enabled: false, input: request, kind: 'not-authorized-operator' },
	{
		name: 'unknown operator',
		enabled: true,
		input: { ...request, sub: sid },
		kind: 'not-authorized-operator',
	},
	{
		name: 'other audience',
		enabled: true,
		input: { ...request, audience: audience + '/other' },
		kind: 'audience-not-allowed',
	},
	{
		name: 'root with organization',
		enabled: true,
		input: { ...request, action: 'can_retire_root' },
		kind: 'invalid-request',
	},
	{
		name: 'missing organization',
		enabled: true,
		input: { ...base, action: 'rotate' },
		kind: 'invalid-request',
	},
	{
		name: 'null organization',
		enabled: true,
		input: { ...request, organizationId: null },
		kind: 'invalid-request',
	},
	{
		name: 'unexpected field',
		enabled: true,
		input: { ...request, at: nowMs },
		kind: 'invalid-request',
	},
	{
		name: 'uppercase subject',
		enabled: true,
		input: { ...request, sub: sub.toUpperCase() },
		kind: 'invalid-request',
	},
] as const)(
	'refuses $name before limiter, storage and signing',
	async ({ input, kind, enabled }): Promise<void> => {
		const fixture = issuerFixture(enabled);
		expect(await fixture.mint(input)).toEqual({ ok: false, refusal: { kind } });
		for (const operation of [
			fixture.allow,
			fixture.openDatabase,
			fixture.readStatus,
			fixture.readFactor,
			fixture.signClaims,
			fixture.recordMint,
		])
			expect(operation).not.toHaveBeenCalled();
	},
);

it.each(['expired', 'revoked'] as const)(
	'preserves the %s session verdict without reading factors',
	async (kind): Promise<void> => {
		const fixture = issuerFixture();
		fixture.readStatus.mockResolvedValue({ kind: 'available', value: { kind } });
		expect(await fixture.mint(request)).toEqual({
			ok: false,
			refusal: { kind: `session-${kind}` },
		});
		expect(fixture.readFactor).not.toHaveBeenCalled();
		expect(fixture.signClaims).not.toHaveBeenCalled();
	},
);

const decision = {
	issuer,
	accessTokenSeconds: 300,
	request,
	sessionStatus: 'live',
	nowMs,
	jti,
} as const;
it.each([
	{ name: 'stale by one millisecond', method: 'passkey', at: nowMs - 60_001 },
	{ name: 'future by one millisecond', method: 'passkey', at: nowMs + 1 },
	{ name: 'app-only staging entry or TOTP', method: 'app', at: nowMs },
	{ name: 'recovery code', method: 'recoveryCode', at: nowMs },
])('requires passkey step-up for $name', ({ method, at }): void => {
	const factorConfirmation = secondFactorConfirmationSchema.parse({
		kind: 'confirmed',
		method,
		at,
	});
	expect(decideVaultAdminOperatorClaims({ ...decision, factorConfirmation })).toEqual(
		passkeyRequired,
	);
});

it('requires a confirmed discriminant even if a stale object retains passkey fields', (): void => {
	// Without the kind guard, method and time alone would admit this structural input.
	const factorConfirmation = {
		kind: 'unconfirmed',
		method: 'passkey',
		at: epochMillisecondsSchema.parse(stampedAt),
	} as const;
	expect(decideVaultAdminOperatorClaims({ ...decision, factorConfirmation })).toEqual(
		passkeyRequired,
	);
});

it('requires step-up for an unconfirmed or missing factor, including a lost factor row', async (): Promise<void> => {
	expect(
		decideVaultAdminOperatorClaims({ ...decision, factorConfirmation: { kind: 'unconfirmed' } }),
	).toEqual(passkeyRequired);
	const fixture = issuerFixture();
	fixture.readFactor.mockResolvedValue({ kind: 'available', value: null });
	expect(await fixture.mint(request)).toEqual(passkeyRequired);
	expect(fixture.signClaims).not.toHaveBeenCalled();
});

it.each([0, 17_450, 60_000])(
	'admits a passkey aged %i ms and caps expiry at its action deadline',
	(age): void => {
		const at = nowMs - age;
		const factorConfirmation = secondFactorConfirmationSchema.parse({
			kind: 'confirmed',
			method: 'passkey',
			at,
		});
		const result = decideVaultAdminOperatorClaims({ ...decision, factorConfirmation });
		if (!result.ok) throw new Error(result.refusal.kind);
		expect(result.claims.second_factor_at).toBe(Math.floor(at / 1000));
		expect(result.claims.exp).toBe(Math.floor(at / 1000) + 300);
		if (age > 0) expect(result.claims.second_factor_at).toBeLessThan(result.claims.iat);
		expect(
			decideVaultAdminOperatorClaims({ ...decision, factorConfirmation, accessTokenSeconds: 5 }),
		).toMatchObject({ ok: true, claims: { exp: result.claims.iat + 5 } });
		expect(
			decideVaultAdminOperatorClaims({ ...decision, factorConfirmation, accessTokenSeconds: 0 }),
		).toEqual(passkeyRequired);
	},
);

it('omits factor and organization on root inspection and caps even an oversized configured TTL', (): void => {
	const result = decideVaultAdminOperatorClaims({
		...decision,
		accessTokenSeconds: 301,
		request: { ...base, action: 'can_retire_root' },
		factorConfirmation: null,
	});
	const iat = Math.floor(nowMs / 1000);
	expect(result).toEqual({
		ok: true,
		claims: {
			iss: issuer,
			aud: audience,
			sub,
			jti,
			token_profile: 'vault-admin-operator',
			vault_action: 'can_retire_root',
			iat,
			exp: iat + 300,
		},
	});
	expect(
		decideVaultAdminOperatorClaims({
			...decision,
			jti: 'invalid',
			request: { ...request, action: 'inspect' },
			factorConfirmation: null,
		}),
	).toEqual(unavailable);
});

it('applies the per-operator budget before storage', async (): Promise<void> => {
	const fixture = issuerFixture();
	fixture.allow
		.mockResolvedValueOnce({ kind: 'limited', retryAfterSeconds: 17 })
		.mockResolvedValueOnce({ kind: 'unavailable' });
	expect(await fixture.mint(request)).toEqual({
		ok: false,
		refusal: { kind: 'rate-limited', retryAfterSeconds: 17 },
	});
	expect(fixture.allow).toHaveBeenCalledWith({
		requestClass: 'person-link-token',
		address: `operator-mint:${sub}`,
	});
	expect(await fixture.mint(request)).toEqual(unavailable);
	expect(fixture.readStatus).not.toHaveBeenCalled();
});

it('closes failed store reads and thrown operations before signing', async (): Promise<void> => {
	const fixture = issuerFixture();
	fixture.readStatus.mockResolvedValueOnce(storeFailure);
	expect(await fixture.mint(request)).toEqual(unavailable);
	expect(fixture.readFactor).not.toHaveBeenCalled();
	fixture.readFactor
		.mockResolvedValueOnce(storeFailure)
		.mockRejectedValueOnce(new Error('read failed'));
	expect(await fixture.mint(request)).toEqual(unavailable);
	expect(await fixture.mint(request)).toEqual(unavailable);
	expect(fixture.signClaims).not.toHaveBeenCalled();
});

it('contains signing errors and never records a failed signature', async (): Promise<void> => {
	const fixture = issuerFixture();
	fixture.signClaims.mockRejectedValue(new Error(syntheticToken));
	expect(await fixture.mint(request)).toEqual(unavailable);
	expect(fixture.recordMint).not.toHaveBeenCalled();
	expect(fixture.log).not.toHaveBeenCalled();
});

it('withholds a signed token on failed audit and never logs or stores its bytes', async (): Promise<void> => {
	const fixture = issuerFixture();
	fixture.recordMint.mockResolvedValueOnce(storeFailure);
	expect(await fixture.mint(request)).toEqual(unavailable);
	expect(fixture.signClaims).toHaveBeenCalledTimes(1);
	expect(fixture.recordMint).toHaveBeenCalledExactlyOnceWith({
		jti,
		personId: sub,
		action: 'rotate',
		audience,
		organizationId,
	});
	expect(fixture.log).not.toHaveBeenCalled();
	const result = await fixture.mint(request);
	expect(vaultAdminOperatorMintResultSchema.parse(result)).toEqual({
		ok: true,
		token: syntheticToken,
		jti,
		issuedAtEpochSeconds: Math.floor(nowMs / 1000),
		expiresAtEpochSeconds: Math.floor(stampedAt / 1000) + 300,
		secondFactorAtEpochSeconds: Math.floor(stampedAt / 1000),
	});
	expect(fixture.readStatus).toHaveBeenCalledWith(sub, sid);
	expect(fixture.readFactor).toHaveBeenCalledWith(sub, sid);
	expect(
		JSON.stringify([fixture.recordMint.mock.calls, fixture.log.mock.calls]).includes(
			syntheticToken,
		),
	).toBe(false);
});

it.each([
	[{ kind: 'invalid-request' }, 400],
	[{ kind: 'not-authorized-operator' }, 403],
	[{ kind: 'audience-not-allowed' }, 403],
	[{ kind: 'session-revoked' }, 401],
	[{ kind: 'session-expired' }, 401],
	[passkeyRequired.refusal, 403],
	[{ kind: 'rate-limited', retryAfterSeconds: 10 }, 429],
	[unavailable.refusal, 503],
] as const)('maps %j to %i and rejects extra data', (refusal, status): void => {
	expect(
		vaultAdminOperatorMintRefusalStatus(vaultAdminOperatorMintRefusalSchema.parse(refusal)),
	).toBe(status);
	expect(
		vaultAdminOperatorMintResultSchema.safeParse({ ok: false, refusal, token: syntheticToken })
			.success,
	).toBe(false);
});
