import { z } from 'zod';

import { vaultAdminActions } from '#tool-access/contracts/vault-admin-operator-token';

/** Issuance requires a passkey confirmed within 60 seconds. Verification allows 300 seconds. */
export const vaultAdminOperatorIssuancePasskeyMaxAgeSeconds = 60;
export const vaultAdminOperatorPasskeyAcr = 'urn:switchboard:2fa:passkey';

export const vaultAdminOperatorMintRequestSchema = z
	.strictObject({
		sid: z.uuidv7().lowercase(),
		sub: z.uuidv7().lowercase(),
		audience: z.url({ protocol: /^https$/ }),
		action: z.enum(vaultAdminActions),
		organizationId: z.uuidv7().lowercase().nullable().optional(),
	})
	.refine(({ action, organizationId }) =>
		action === 'can_retire_root'
			? organizationId === undefined || organizationId === null
			: typeof organizationId === 'string',
	);
export type VaultAdminOperatorMintRequest = z.infer<typeof vaultAdminOperatorMintRequestSchema>;

export const vaultAdminOperatorMintRefusalSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('invalid-request') }),
	z.strictObject({ kind: z.literal('not-authorized-operator') }),
	z.strictObject({ kind: z.literal('audience-not-allowed') }),
	z.strictObject({ kind: z.literal('session-revoked') }),
	z.strictObject({ kind: z.literal('session-expired') }),
	z.strictObject({
		kind: z.literal('second-factor-required'),
		maxAgeSeconds: z.literal(vaultAdminOperatorIssuancePasskeyMaxAgeSeconds),
		acr: z.literal(vaultAdminOperatorPasskeyAcr),
	}),
	z.strictObject({ kind: z.literal('rate-limited'), retryAfterSeconds: z.int().positive() }),
	z.strictObject({ kind: z.literal('unavailable') }),
]);
export type VaultAdminOperatorMintRefusal = z.infer<typeof vaultAdminOperatorMintRefusalSchema>;
const refusalStatuses = {
	'invalid-request': 400,
	'session-revoked': 401,
	'session-expired': 401,
	'not-authorized-operator': 403,
	'audience-not-allowed': 403,
	'second-factor-required': 403,
	'rate-limited': 429,
	unavailable: 503,
} as const satisfies Record<VaultAdminOperatorMintRefusal['kind'], 400 | 401 | 403 | 429 | 503>;

export function vaultAdminOperatorMintRefusalStatus(
	refusal: VaultAdminOperatorMintRefusal,
): 400 | 401 | 403 | 429 | 503 {
	return refusalStatuses[refusal.kind];
}

const epochSeconds = z.int().nonnegative();
export const vaultAdminOperatorMintResultSchema = z.discriminatedUnion('ok', [
	z.strictObject({
		ok: z.literal(true),
		token: z.string().min(1),
		jti: z.uuidv7(),
		issuedAtEpochSeconds: epochSeconds,
		expiresAtEpochSeconds: epochSeconds,
		secondFactorAtEpochSeconds: epochSeconds.nullable(),
	}),
	z.strictObject({ ok: z.literal(false), refusal: vaultAdminOperatorMintRefusalSchema }),
]);
export type VaultAdminOperatorMintResult = z.infer<typeof vaultAdminOperatorMintResultSchema>;

export interface VaultAdminOperatorTokenIssuer {
	readonly mintVaultAdminOperatorToken: (
		input: VaultAdminOperatorMintRequest,
	) => Promise<VaultAdminOperatorMintResult>;
}
