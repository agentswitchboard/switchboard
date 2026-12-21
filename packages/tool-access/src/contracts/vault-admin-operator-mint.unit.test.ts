import * as hegel from '@hegeldev/hegel';
import * as gen from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import {
	vaultAdminOperatorMintRequestSchema,
	vaultAdminOperatorMintRefusalSchema,
	vaultAdminOperatorMintRefusalStatus,
	vaultAdminOperatorMintResultSchema,
} from '#tool-access/contracts/vault-admin-operator-mint';

const base = {
	sid: '019f0000-0000-7000-8000-000000000001',
	sub: '019f0000-0000-7000-8000-000000000002',
	audience: 'https://ops.example.invalid',
};
const organizationId = '019f0000-0000-7000-8000-000000000003';
const scopedActions = ['inspect', 'initialize', 'rotate', 'sweep', 'retire'] as const;
const rootRequest = { ...base, action: 'can_retire_root' };
const scopedRequest = { ...base, action: 'rotate', organizationId };

it.each(scopedActions)('requires an organization for %s', (action): void => {
	const request = { ...base, action, organizationId };
	expect(vaultAdminOperatorMintRequestSchema.parse(request)).toStrictEqual(request);
	expect(vaultAdminOperatorMintRequestSchema.safeParse({ ...base, action }).success).toBe(false);
	expect(
		vaultAdminOperatorMintRequestSchema.safeParse({ ...base, action, organizationId: null })
			.success,
	).toBe(false);
});

it('permits an absent or null organization only for root inspection', (): void => {
	for (const request of [rootRequest, { ...rootRequest, organizationId: null }])
		expect(vaultAdminOperatorMintRequestSchema.parse(request)).toStrictEqual(request);
	expect(
		vaultAdminOperatorMintRequestSchema.safeParse({ ...rootRequest, organizationId }).success,
	).toBe(false);
});

it.each([
	{ sid: base.sid.toUpperCase() },
	{ sub: base.sub.toUpperCase() },
	{ organizationId: organizationId.toUpperCase() },
	{ audience: 'http://ops.example.invalid' },
	{ extra: true },
	{ action: 'unknown' },
])('rejects invalid mint request fields %j', (change): void => {
	expect(
		vaultAdminOperatorMintRequestSchema.safeParse({ ...scopedRequest, ...change }).success,
	).toBe(false);
});

const stepUp = {
	kind: 'second-factor-required',
	maxAgeSeconds: 60,
	acr: 'urn:switchboard:2fa:passkey',
} as const;
it.each([
	[{ kind: 'invalid-request' }, 400],
	[{ kind: 'session-revoked' }, 401],
	[{ kind: 'session-expired' }, 401],
	[{ kind: 'not-authorized-operator' }, 403],
	[{ kind: 'audience-not-allowed' }, 403],
	[stepUp, 403],
	[{ kind: 'rate-limited', retryAfterSeconds: 15 }, 429],
	[{ kind: 'unavailable' }, 503],
] as const)('preserves the closed refusal %j and maps it to HTTP %i', (refusal, status): void => {
	const parsed = vaultAdminOperatorMintRefusalSchema.parse(refusal);
	expect(parsed).toStrictEqual(refusal);
	expect(vaultAdminOperatorMintRefusalStatus(parsed)).toBe(status);
	const result = { ok: false, refusal };
	expect(vaultAdminOperatorMintResultSchema.parse(result)).toStrictEqual(result);
	expect(vaultAdminOperatorMintRefusalSchema.safeParse({ ...refusal, extra: true }).success).toBe(
		false,
	);
	expect(
		vaultAdminOperatorMintResultSchema.safeParse({ ...result, token: 'unexpected' }).success,
	).toBe(false);
});

it.each([
	{ ...stepUp, maxAgeSeconds: 300 },
	{ ...stepUp, acr: 'other' },
	{ kind: 'rate-limited', retryAfterSeconds: 0 },
	{ kind: 'rate-limited', retryAfterSeconds: -1 },
	{ kind: 'unknown' },
])('rejects malformed refusal %j even inside a result', (refusal): void => {
	expect(vaultAdminOperatorMintRefusalSchema.safeParse(refusal).success).toBe(false);
	expect(vaultAdminOperatorMintResultSchema.safeParse({ ok: false, refusal }).success).toBe(false);
});

const issued = {
	ok: true,
	token: 'synthetic.signed.token',
	jti: '019f0000-0000-7000-8000-000000000004',
	issuedAtEpochSeconds: 1000,
	expiresAtEpochSeconds: 1250,
	secondFactorAtEpochSeconds: 950,
};

it.each([null, 950])(
	'preserves a successful result with factor time %j',
	(secondFactorAtEpochSeconds): void => {
		const result = { ...issued, secondFactorAtEpochSeconds };
		expect(vaultAdminOperatorMintResultSchema.parse(result)).toStrictEqual(result);
	},
);

it.each([
	{ token: '' },
	{ jti: '550e8400-e29b-41d4-a716-446655440000' },
	{ issuedAtEpochSeconds: -1 },
	{ expiresAtEpochSeconds: -1 },
	{ secondFactorAtEpochSeconds: -1 },
	{ extra: true },
])('rejects invalid success fields %j', (change): void => {
	expect(vaultAdminOperatorMintResultSchema.safeParse({ ...issued, ...change }).success).toBe(
		false,
	);
});

it('keeps root and organization scopes disjoint for generated organization IDs', (): void => {
	hegel.test(
		(tc) => {
			const suffix = tc.draw(gen.integers({ minValue: 1, maxValue: 999999 }));
			const id = `019f0000-0000-7000-8000-${String(suffix).padStart(12, '0')}`;
			const action = tc.draw(gen.sampledFrom(scopedActions));
			const request = { ...base, action, organizationId: id };
			expect(vaultAdminOperatorMintRequestSchema.parse(request)).toStrictEqual(request);
			expect(
				vaultAdminOperatorMintRequestSchema.safeParse({ ...rootRequest, organizationId: id })
					.success,
			).toBe(false);
			expect(
				vaultAdminOperatorMintRequestSchema.safeParse({
					...request,
					organizationId: id.toUpperCase(),
				}).success,
			).toBe(false);
		},
		{ testCases: 200, derandomize: true, database: hegel.Database.disabled },
	);
});
