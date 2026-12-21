import {
	vaultAdminActions,
	vaultAdminMutationActions,
	vaultAdminOperatorTokenClaimsSchema,
	vaultAdminOperatorTokenMaxLifetimeSeconds,
	vaultAdminOperatorPasskeyMaxAgeSeconds,
	vaultAdminOperatorTokenProfile,
	type VaultAdminAction,
	type VaultAdminOperatorTokenClaims,
} from '@agent-collaboration/tool-access/contracts';
import { z } from 'zod';

import { createSignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import type { SignInHttpConfiguration } from '#sign-in-core/better-auth/sign-in-http-handler';
import type { VaultAdminOperatorConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { requestLimitAddressKey } from '#sign-in-core/request-limits/request-limit-policy';
import type { SecondFactorConfirmation } from '#sign-in-core/second-factors/second-factor-step-up';
import type { PersonSessionStatus } from '#sign-in-core/storage/models/person-session-records';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

export const vaultAdminOperatorIssuancePasskeyMaxAgeSeconds = 60;
const passkeyAcr = 'urn:switchboard:2fa:passkey';
const vaultAdminMutationSet: ReadonlySet<VaultAdminAction> = new Set(vaultAdminMutationActions);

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
		acr: z.literal(passkeyAcr),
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
type MintDenied = Extract<VaultAdminOperatorMintResult, { ok: false }>;
export interface VaultAdminOperatorTokenIssuer {
	readonly mintVaultAdminOperatorToken: (
		input: VaultAdminOperatorMintRequest,
	) => Promise<VaultAdminOperatorMintResult>;
}

function unavailable(): MintDenied {
	return { ok: false, refusal: { kind: 'unavailable' } };
}
function requirePasskey(): MintDenied {
	return {
		ok: false,
		refusal: {
			kind: 'second-factor-required',
			maxAgeSeconds: vaultAdminOperatorIssuancePasskeyMaxAgeSeconds,
			acr: passkeyAcr,
		},
	};
}

export function admitVaultAdminOperatorCaller(
	config: VaultAdminOperatorConfiguration | undefined,
	request: VaultAdminOperatorMintRequest,
): { readonly ok: true } | MintDenied {
	if (config === undefined || !config.allowedPersonIds.includes(request.sub))
		return { ok: false, refusal: { kind: 'not-authorized-operator' } };
	if (!config.allowedAudiences.includes(request.audience))
		return { ok: false, refusal: { kind: 'audience-not-allowed' } };
	return { ok: true };
}

export function decideVaultAdminOperatorClaims(props: {
	readonly issuer: string;
	readonly accessTokenSeconds: number;
	readonly request: VaultAdminOperatorMintRequest;
	readonly sessionStatus: PersonSessionStatus['kind'];
	readonly factorConfirmation: SecondFactorConfirmation | null;
	readonly nowMs: number;
	readonly jti: string;
}): { readonly ok: true; readonly claims: VaultAdminOperatorTokenClaims } | MintDenied {
	const { issuer, accessTokenSeconds, request, sessionStatus, factorConfirmation, nowMs, jti } =
		props;
	if (sessionStatus === 'expired') return { ok: false, refusal: { kind: 'session-expired' } };
	if (sessionStatus === 'revoked') return { ok: false, refusal: { kind: 'session-revoked' } };
	const isMutation = vaultAdminMutationSet.has(request.action);
	const iat = Math.floor(nowMs / 1000);
	const ttlSeconds = Math.min(accessTokenSeconds, vaultAdminOperatorTokenMaxLifetimeSeconds);
	let exp = iat + ttlSeconds;
	let secondFactorAtEpochSeconds: number | undefined;
	if (isMutation) {
		if (
			factorConfirmation === null ||
			factorConfirmation.kind !== 'confirmed' ||
			factorConfirmation.method !== 'passkey' ||
			factorConfirmation.at > nowMs ||
			nowMs - factorConfirmation.at > vaultAdminOperatorIssuancePasskeyMaxAgeSeconds * 1000
		)
			return requirePasskey();
		secondFactorAtEpochSeconds = Math.floor(factorConfirmation.at / 1000);
		exp = Math.min(exp, secondFactorAtEpochSeconds + vaultAdminOperatorPasskeyMaxAgeSeconds);
		if (exp <= iat) return requirePasskey();
	}
	const candidateClaims = {
		iss: issuer,
		aud: request.audience,
		token_profile: vaultAdminOperatorTokenProfile,
		sub: request.sub,
		iat,
		exp,
		jti,
		vault_action: request.action,
		...(request.organizationId === undefined || request.organizationId === null
			? {}
			: { organization_id: request.organizationId }),
		...(isMutation
			? { second_factor_method: 'passkey' as const, second_factor_at: secondFactorAtEpochSeconds }
			: {}),
	};
	const parsedClaims = vaultAdminOperatorTokenClaimsSchema.safeParse(candidateClaims);
	if (!parsedClaims.success) return unavailable();
	return { ok: true, claims: parsedClaims.data };
}

export function createVaultAdminOperatorTokenIssuer(
	httpConfiguration: SignInHttpConfiguration,
	overrides?: { readonly signClaims?: (claims: VaultAdminOperatorTokenClaims) => Promise<string> },
): VaultAdminOperatorTokenIssuer {
	async function signWithProvider(claims: VaultAdminOperatorTokenClaims): Promise<string> {
		const provider = createSignInProvider({
			...httpConfiguration,
			requestState: createProviderRequestState(),
			authority: { kind: 'public' },
		});
		const signed = await provider.api.signVaultAdminOperatorToken({ body: claims });
		return signed.token;
	}
	const signClaims = overrides?.signClaims ?? signWithProvider;
	return {
		async mintVaultAdminOperatorToken(input): Promise<VaultAdminOperatorMintResult> {
			try {
				const parsed = vaultAdminOperatorMintRequestSchema.safeParse(input);
				if (!parsed.success) return { ok: false, refusal: { kind: 'invalid-request' } };
				const request = parsed.data;
				const { configuration, platform, store } = httpConfiguration;
				const admitted = admitVaultAdminOperatorCaller(configuration.vaultAdminOperator, request);
				if (!admitted.ok) return admitted;
				// Shares PERSON_LINK_TOKENS (30 requests per 60s) with an isolated per-operator key.
				const limit = await platform.requestLimiter.allow({
					requestClass: 'person-link-token',
					address: requestLimitAddressKey(`operator-mint:${request.sub}`),
				});
				if (limit.kind === 'limited')
					return {
						ok: false,
						refusal: { kind: 'rate-limited', retryAfterSeconds: limit.retryAfterSeconds },
					};
				if (limit.kind !== 'allowed') return unavailable();
				const sessionResult = await store.persons.readPersonSessionWithStatus(
					request.sub,
					request.sid,
				);
				if (sessionResult.kind !== 'available') return unavailable();
				let factorConfirmation: SecondFactorConfirmation | null = null;
				if (sessionResult.value.kind === 'live') {
					const factorResult = await store.factors.readSession(
						personIdSchema.parse(request.sub),
						uuid7Schema.parse(request.sid),
					);
					if (factorResult.kind !== 'available') return unavailable();
					factorConfirmation = factorResult.value?.confirmation ?? null;
				}
				const decision = decideVaultAdminOperatorClaims({
					issuer: configuration.issuer,
					accessTokenSeconds: configuration.accessTokenSeconds,
					request,
					sessionStatus: sessionResult.value.kind,
					factorConfirmation,
					nowMs: platform.clock.now(),
					jti: platform.ids.nextId(),
				});
				if (!decision.ok) return decision;
				const { claims } = decision;
				const token = await signClaims(claims);
				const audit = await store.operatorTokens.recordMint({
					jti: claims.jti,
					personId: request.sub,
					action: request.action,
					audience: request.audience,
					organizationId: request.organizationId ?? null,
				});
				if (audit.kind !== 'available') return unavailable();
				return {
					ok: true,
					token,
					jti: claims.jti,
					issuedAtEpochSeconds: claims.iat,
					expiresAtEpochSeconds: claims.exp,
					secondFactorAtEpochSeconds: claims.second_factor_at ?? null,
				};
			} catch {
				return unavailable();
			}
		},
	};
}
