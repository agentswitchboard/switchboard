import type { FetchImplementation } from 'jose';
import { z } from 'zod';

import {
	createMcpSignatureCheck,
	mcpTokenType,
	mcpTokenIssuedAtSkewSeconds,
} from '#tool-access/contracts/mcp-signed-token';

export const vaultAdminOperatorTokenType = mcpTokenType;
export const vaultAdminOperatorTokenProfile = 'vault-admin-operator';
export const vaultAdminOperatorTokenMaxLifetimeSeconds = 300;
/** Verification allows a 300-second passkey age. Issuance requires confirmation within 60 seconds. */
export const vaultAdminOperatorPasskeyMaxAgeSeconds = 300;
export const vaultAdminOperatorClockSkewSeconds = mcpTokenIssuedAtSkewSeconds;
export const vaultAdminMutationActions = ['initialize', 'rotate', 'sweep', 'retire'] as const;
export const vaultAdminActions = [
	'inspect',
	...vaultAdminMutationActions,
	'can_retire_root',
] as const;
export const vaultAdminSecondFactorMethods = ['passkey', 'totp'] as const;
export type VaultAdminAction = (typeof vaultAdminActions)[number];
const mutations: ReadonlySet<VaultAdminAction> = new Set(vaultAdminMutationActions);
const httpsUrl = z.url({ protocol: /^https$/ });
export const vaultAdminOperatorTokenClaimsSchema = z
	.strictObject({
		iss: httpsUrl,
		aud: httpsUrl,
		token_profile: z.literal(vaultAdminOperatorTokenProfile),
		sub: z.uuidv7(),
		iat: z.int().nonnegative(),
		exp: z.int().nonnegative(),
		jti: z.uuidv7(),
		vault_action: z.enum(vaultAdminActions),
		organization_id: z.uuidv7().nullable().optional(),
		second_factor_method: z.enum(vaultAdminSecondFactorMethods).optional(),
		second_factor_at: z.int().nonnegative().optional(),
	})
	.refine(({ exp, iat }) => exp > iat && exp - iat <= vaultAdminOperatorTokenMaxLifetimeSeconds)
	.refine(({ vault_action, organization_id }) =>
		vault_action === 'can_retire_root'
			? organization_id === undefined || organization_id === null
			: typeof organization_id === 'string',
	)
	.refine(
		({ vault_action, second_factor_method, second_factor_at }) =>
			!mutations.has(vault_action) ||
			(second_factor_method === 'passkey' && typeof second_factor_at === 'number'),
	)
	.refine(
		({ iat, second_factor_at }) =>
			second_factor_at === undefined ||
			second_factor_at <= iat + vaultAdminOperatorClockSkewSeconds,
	);
export type VaultAdminOperatorTokenClaims = z.infer<typeof vaultAdminOperatorTokenClaimsSchema>;

export interface VaultAdminOperatorTokenVerifierOptions {
	readonly issuer: string;
	readonly audience: string;
	readonly jwksUrl: URL;
	readonly allowedPersonIds: ReadonlySet<string> | readonly string[];
	readonly now: () => number;
	readonly jwksFetch?: FetchImplementation;
}
export type VaultAdminExpectedScope =
	| { readonly action: 'can_retire_root' }
	| {
			readonly action: Exclude<VaultAdminAction, 'can_retire_root'>;
			readonly organizationId: string;
	  };
export interface VaultAdminOperatorProof {
	readonly personId: string;
	readonly action: VaultAdminAction;
	readonly organizationId: string | null;
	readonly jti: string;
	readonly issuedAt: number;
	readonly expiresAt: number;
	readonly secondFactorAt: number | null;
}
export type VaultAdminOperatorRefusalReason =
	| 'wrong-token-type'
	| 'bad-signature'
	| 'invalid-claims'
	| 'wrong-issuer'
	| 'wrong-audience'
	| 'not-authorized-operator'
	| 'expired'
	| 'issued-in-future'
	| 'wrong-action'
	| 'wrong-organization'
	| 'step-up-in-future'
	| 'step-up-expired';
export type VaultAdminOperatorTokenVerification =
	| { readonly kind: 'verified'; readonly proof: VaultAdminOperatorProof }
	| { readonly kind: 'refused'; readonly reason: VaultAdminOperatorRefusalReason }
	| { readonly kind: 'unavailable'; readonly reason: 'keys-unreachable' };
export interface VaultAdminOperatorTokenVerifier {
	verify(
		token: string,
		expected: VaultAdminExpectedScope,
	): Promise<VaultAdminOperatorTokenVerification>;
}

export function createVaultAdminOperatorTokenVerifier(
	options: VaultAdminOperatorTokenVerifierOptions,
): VaultAdminOperatorTokenVerifier {
	const issuer = httpsUrl.parse(options.issuer);
	const audience = httpsUrl.parse(options.audience);
	const allowedPersonSet = new Set(
		z
			.array(z.uuidv7().lowercase())
			.min(1)
			.parse([...options.allowedPersonIds]),
	);
	const { now } = options;
	if (typeof now !== 'function') throw new TypeError('Operator verification requires a clock');
	const check = createMcpSignatureCheck(
		{ ...options, issuer, now },
		vaultAdminOperatorTokenClaimsSchema,
	);
	return {
		async verify(
			token: string,
			expected: VaultAdminExpectedScope,
		): Promise<VaultAdminOperatorTokenVerification> {
			const result = await check(token);
			if (result.kind !== 'verified') return result;
			const claims = result.proof;
			if (claims.aud !== audience) return { kind: 'refused', reason: 'wrong-audience' };
			if (!allowedPersonSet.has(claims.sub))
				return { kind: 'refused', reason: 'not-authorized-operator' };
			if (claims.vault_action !== expected.action)
				return { kind: 'refused', reason: 'wrong-action' };
			if (
				expected.action !== 'can_retire_root' &&
				claims.organization_id !== expected.organizationId
			)
				return { kind: 'refused', reason: 'wrong-organization' };
			if (mutations.has(claims.vault_action)) {
				const at = claims.second_factor_at;
				if (at === undefined) return { kind: 'refused', reason: 'invalid-claims' };
				const nowSec = Math.floor(now() / 1000);
				if (at > nowSec + vaultAdminOperatorClockSkewSeconds)
					return { kind: 'refused', reason: 'step-up-in-future' };
				if (nowSec - at > vaultAdminOperatorPasskeyMaxAgeSeconds)
					return { kind: 'refused', reason: 'step-up-expired' };
			}
			return {
				kind: 'verified',
				proof: {
					personId: claims.sub,
					action: claims.vault_action,
					organizationId: claims.organization_id ?? null,
					jti: claims.jti,
					issuedAt: claims.iat,
					expiresAt: claims.exp,
					secondFactorAt: claims.second_factor_at ?? null,
				},
			};
		},
	};
}
