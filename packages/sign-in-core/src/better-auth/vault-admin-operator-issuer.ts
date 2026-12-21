import {
	vaultAdminOperatorIssuancePasskeyMaxAgeSeconds,
	vaultAdminOperatorMintRequestSchema,
	vaultAdminOperatorPasskeyAcr,
	type VaultAdminOperatorMintRequest,
	type VaultAdminOperatorMintResult,
	type VaultAdminOperatorTokenIssuer,
	vaultAdminMutationActions,
	vaultAdminOperatorTokenClaimsSchema,
	vaultAdminOperatorTokenMaxLifetimeSeconds,
	vaultAdminOperatorPasskeyMaxAgeSeconds,
	vaultAdminOperatorTokenProfile,
	type VaultAdminAction,
	type VaultAdminOperatorTokenClaims,
} from '@agent-collaboration/tool-access/contracts';

import { createSignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import type { SignInHttpConfiguration } from '#sign-in-core/better-auth/sign-in-http-handler';
import type { VaultAdminOperatorConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { requestLimitAddressKey } from '#sign-in-core/request-limits/request-limit-policy';
import type { SecondFactorConfirmation } from '#sign-in-core/second-factors/second-factor-step-up';
import type { PersonSessionStatus } from '#sign-in-core/storage/models/person-session-records';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

export {
	vaultAdminOperatorIssuancePasskeyMaxAgeSeconds,
	vaultAdminOperatorMintRequestSchema,
	vaultAdminOperatorPasskeyAcr,
	type VaultAdminOperatorMintRequest,
	type VaultAdminOperatorMintResult,
	type VaultAdminOperatorTokenIssuer,
	vaultAdminOperatorMintRefusalSchema,
	vaultAdminOperatorMintRefusalStatus,
	vaultAdminOperatorMintResultSchema,
	type VaultAdminOperatorMintRefusal,
} from '@agent-collaboration/tool-access/contracts';

const vaultAdminMutationSet: ReadonlySet<VaultAdminAction> = new Set(vaultAdminMutationActions);
type MintDenied = Extract<VaultAdminOperatorMintResult, { ok: false }>;

function unavailable(): MintDenied {
	return { ok: false, refusal: { kind: 'unavailable' } };
}
function requirePasskey(): MintDenied {
	return {
		ok: false,
		refusal: {
			kind: 'second-factor-required',
			maxAgeSeconds: vaultAdminOperatorIssuancePasskeyMaxAgeSeconds,
			acr: vaultAdminOperatorPasskeyAcr,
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
