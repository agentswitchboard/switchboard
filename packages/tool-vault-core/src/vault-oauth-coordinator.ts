import { z } from 'zod';

import {
	mcpScopeSchema,
	pinnedHostSchema,
	wireCredentialStateOfVaultProjection,
	type CentralPortalRpcClient,
} from '#tool-vault-core/central-portal-rpc-contracts';
import {
	openOAuthStateV1,
	type OpenOAuthStateResult,
} from '#tool-vault-core/vault-capability-sealing';
import type {
	ConsumeOAuthCeremonyResult,
	PromoteOAuthCeremonyResult,
	StageOAuthCeremonyResultResult,
	ReadPendingCeremonyActivationResult,
} from '#tool-vault-core/vault-ceremony-store';
import type {
	WriteRefreshedCredentialResult,
	ReadCredentialForRefreshResult,
} from '#tool-vault-core/vault-credential-store';
import {
	canonicalUuidV7Schema,
	invalidEntityIdentifier,
} from '#tool-vault-core/vault-entity-identifiers';
import type { VaultKekRing } from '#tool-vault-core/vault-kek-ring';
import type {
	ReadOAuthClientResult,
	VaultOAuthClientConfig,
} from '#tool-vault-core/vault-oauth-client-store';
import {
	exchangeAuthorizationCode,
	oauthRedirectUriSchema,
	refreshOAuthAccessToken,
	type OAuthTokenEndpointOptions,
	type OAuthTokenResult,
	type VerifiedOAuthTokenResponse,
} from '#tool-vault-core/vault-oauth-protocol';
import type { OrgVaultSession, VaultBootRefusal } from '#tool-vault-core/vault-org-session';
import { normalizeAllowedHosts } from '#tool-vault-core/vault-store-port';

export type OAuthProviderIdentityResolver = (props: {
	readonly connectorId: string;
	readonly client: VaultOAuthClientConfig;
	readonly tokenResponse: VerifiedOAuthTokenResponse;
	readonly signal: AbortSignal;
}) => Promise<
	| {
			readonly ok: true;
			readonly providerSubject: string;
			readonly grantedScopes: readonly string[];
			readonly allowedHosts: readonly string[];
			readonly ownerPersonId: string | null;
	  }
	| { readonly ok: false; readonly reason: 'identity_unverified' | 'transient_upstream_error' }
>;

const identitySchema = z.object({
	providerSubject: z.string().min(1),
	grantedScopes: z.array(mcpScopeSchema),
	allowedHosts: z
		.array(z.string())
		.transform(normalizeAllowedHosts)
		.pipe(z.array(pinnedHostSchema).min(1)),
	ownerPersonId: canonicalUuidV7Schema.nullable(),
});
const callbackSchema = z.strictObject({
	code: z.string().refine((value) => value.trim().length > 0),
	state: z.string().min(1),
	sessionPersonId: canonicalUuidV7Schema,
	redirectUri: oauthRedirectUriSchema,
});
export type OAuthCallbackRequest = z.infer<typeof callbackSchema>;
export interface OAuthCallbackOptions extends OAuthTokenEndpointOptions {
	readonly keyRing: VaultKekRing;
	readonly orgVaults: { openSession(orgId: string): OrgVaultSession | Promise<OrgVaultSession> };
	readonly central: Pick<CentralPortalRpcClient, 'activateAccount'>;
	readonly resolveIdentity: OAuthProviderIdentityResolver;
}

type Failure<Result> = Extract<Result, { ok: false }>;
type BootFailure = {
	readonly ok: false;
	readonly reason: 'vault_boot_refused';
	readonly bootRefusal: VaultBootRefusal;
};
export type CeremonyActivationResult =
	| PromoteOAuthCeremonyResult
	| Failure<ReadPendingCeremonyActivationResult>
	| BootFailure
	| { readonly ok: false; readonly reason: 'central_sync_pending'; readonly ceremonyId: string }
	| { readonly ok: false; readonly reason: 'staleOrCancelledCeremony' | 'accountNotFound' };
export type OAuthCallbackResult =
	| CeremonyActivationResult
	| Failure<
			| OpenOAuthStateResult
			| ConsumeOAuthCeremonyResult
			| ReadOAuthClientResult
			| OAuthTokenResult
			| StageOAuthCeremonyResultResult
	  >
	| { readonly ok: false; readonly reason: 'invalid_callback' | 'identity_unverified' };

interface ActivationContext {
	readonly session: OrgVaultSession;
	readonly central: Pick<CentralPortalRpcClient, 'activateAccount'>;
	readonly nowMs: () => number;
}

/** The initial exchange and restart recovery send the same authenticated, non-secret fields. */
async function activatePending(
	{ session, central, nowMs }: ActivationContext,
	ceremonyId: string,
): Promise<CeremonyActivationResult> {
	const pending = await session.readPendingCeremonyActivation({ ceremonyId }, nowMs());
	if (!pending.ok) return pending;
	const {
		accountId,
		expectedPriorGeneration,
		targetGeneration,
		providerSubject,
		grantedScopes,
		pinnedHosts,
	} = pending.activation;
	const unconfirmed = { ok: false, reason: 'central_sync_pending', ceremonyId } as const;
	let reply;
	try {
		reply = await central.activateAccount({
			organizationId: session.store.orgId,
			accountId,
			ceremonyId,
			expectedPriorGeneration,
			targetGeneration,
			providerSubject,
			grantedScopes: [...grantedScopes],
			pinnedHosts: [...pinnedHosts],
		});
	} catch {
		return unconfirmed;
	}
	if (reply.result === 'refused') {
		if (reply.reason.kind !== 'staleOrCancelledCeremony' && reply.reason.kind !== 'accountNotFound')
			return unconfirmed;
		const cancelled = session.store.cancelOAuthCeremony({ ceremonyId });
		return cancelled.ok ? { ok: false, reason: reply.reason.kind } : unconfirmed;
	}
	if (reply.accountId !== accountId || reply.accountGeneration !== targetGeneration)
		return unconfirmed;
	return await session.store.promoteOAuthCeremonyResult({ ceremonyId, nowMs: nowMs() });
}

export async function completeOAuthCallback(
	options: OAuthCallbackOptions,
	request: OAuthCallbackRequest,
): Promise<OAuthCallbackResult> {
	if (!canonicalUuidV7Schema.safeParse(request?.sessionPersonId).success)
		return invalidEntityIdentifier;
	const parsed = callbackSchema.safeParse(request);
	if (!parsed.success) return { ok: false, reason: 'invalid_callback' };
	const { sessionPersonId, state, code, redirectUri } = parsed.data;
	const opened = await openOAuthStateV1({
		keyRing: options.keyRing,
		sealedState: state,
		sessionPersonId,
		nowMs: options.nowMs(),
	});
	if (!opened.ok) return opened;
	const session = await options.orgVaults.openSession(opened.state.orgId);
	if (session.store.orgId !== opened.state.orgId) return { ok: false, reason: 'org_mismatch' };
	const boot = await session.ensureBooted(options.nowMs());
	if (!boot.ok) return { ok: false, reason: 'vault_boot_refused', bootRefusal: boot.reason };
	const consumed = await session.store.consumeOAuthCeremony({
		sealedState: state,
		sessionPersonId,
		nowMs: options.nowMs(),
	});
	if (!consumed.ok) return consumed;
	const { connectorId, ceremonyId, pkceVerifier } = consumed.ceremony;
	const config = await session.store.readOAuthClient({ connectorId });
	if (!config.ok) return config;
	const tokens = await exchangeAuthorizationCode(options, {
		client: config.client,
		code,
		redirectUri,
		pkceVerifier,
	});
	if (!tokens.ok) return tokens;
	const { tokenResponse } = tokens;
	const signal =
		options.createDeadlineSignal?.(options.timeoutMs ?? 15_000) ??
		AbortSignal.timeout(options.timeoutMs ?? 15_000);
	let identity;
	try {
		signal.throwIfAborted();
		identity = await options.resolveIdentity({
			connectorId,
			client: config.client,
			tokenResponse,
			signal,
		});
		signal.throwIfAborted();
	} catch {
		return { ok: false, reason: 'transient_upstream_error' };
	}
	if (!identity.ok) return { ok: false, reason: identity.reason };
	const verified = identitySchema.safeParse(identity);
	if (
		!verified.success ||
		(verified.data.ownerPersonId !== null && verified.data.ownerPersonId !== sessionPersonId)
	)
		return { ok: false, reason: 'identity_unverified' };
	const { tokenType, accessToken, refreshToken, accessExpiresAtMs } = tokenResponse;
	const staged = await session.store.stageOAuthCeremonyResult({
		ceremonyId,
		material: { ...verified.data, tokenType, accessToken, refreshToken, accessExpiresAtMs },
	});
	if (!staged.ok) return staged;
	return await activatePending(
		{ session, central: options.central, nowMs: options.nowMs },
		ceremonyId,
	);
}

export async function retryPendingCeremonyActivations(context: ActivationContext): Promise<
	| BootFailure
	| {
			readonly ok: true;
			readonly results: readonly {
				readonly ceremonyId: string;
				readonly result: CeremonyActivationResult;
			}[];
	  }
> {
	const boot = await context.session.ensureBooted(context.nowMs());
	if (!boot.ok) return { ok: false, reason: 'vault_boot_refused', bootRefusal: boot.reason };
	const ids = context.session.store.listCeremoniesPendingCentralSync();
	const results = await Promise.all(
		ids.map(async (ceremonyId) => ({
			ceremonyId,
			result: await activatePending(context, ceremonyId),
		})),
	);
	return { ok: true, results };
}

interface HealthContext {
	readonly session: OrgVaultSession;
	readonly central: Pick<CentralPortalRpcClient, 'projectCredentialHealth'>;
	readonly nowMs: () => number;
}
export type HealthFlushResult =
	| BootFailure
	| { readonly ok: true; readonly acknowledged: number; readonly pending: number };

export async function flushPendingHealthProjections({
	session,
	central,
	nowMs,
}: HealthContext): Promise<HealthFlushResult> {
	const boot = await session.ensureBooted(nowMs());
	if (!boot.ok) return { ok: false, reason: 'vault_boot_refused', bootRefusal: boot.reason };
	const { store } = session;
	const entries = store.listPendingHealthProjections();
	const results = await Promise.all(
		entries.map(async (entry) => {
			const { accountId, accountGeneration, projection } = entry;
			try {
				const reply = await central.projectCredentialHealth({
					organizationId: store.orgId,
					accountId,
					accountGeneration,
					credentialState: wireCredentialStateOfVaultProjection(projection),
				});
				if (reply.result === 'credentialHealthProjected' && reply.accountId === accountId)
					return store.acknowledgeHealthProjection(entry) === 'acknowledged';
			} catch {
				// A lost acknowledgment leaves the exact pending projection available for the next flush.
			}
			return false;
		}),
	);
	return {
		ok: true,
		acknowledged: results.filter(Boolean).length,
		pending: store.listPendingHealthProjections().length,
	};
}

const refreshRequest = z.strictObject({
	accountId: canonicalUuidV7Schema,
	accountGeneration: z.int().positive(),
	refreshLeaseId: canonicalUuidV7Schema,
	leaseDurationMs: z.int().positive(),
});
export type SingleFlightRefreshRequest = z.infer<typeof refreshRequest>;
export type SingleFlightRefreshResult =
	| BootFailure
	| Failure<ReadCredentialForRefreshResult | ReadOAuthClientResult | OAuthTokenResult>
	| WriteRefreshedCredentialResult
	| { readonly ok: false; readonly reason: 'busy' | 'unavailable' | 'invalid_request' };

export async function refreshCredentialSingleFlight(
	options: HealthContext & OAuthTokenEndpointOptions,
	request: SingleFlightRefreshRequest,
): Promise<SingleFlightRefreshResult> {
	const parsed = refreshRequest.safeParse(request);
	if (!parsed.success) return { ok: false, reason: 'invalid_request' };
	const { session, nowMs } = options;
	const boot = await session.ensureBooted(nowMs());
	if (!boot.ok) return { ok: false, reason: 'vault_boot_refused', bootRefusal: boot.reason };
	const { accountId, accountGeneration, refreshLeaseId, leaseDurationMs } = parsed.data;
	const lease = { accountId, accountGeneration, refreshLeaseId };
	const acquiredAt = nowMs();
	const expiresAt = acquiredAt + leaseDurationMs;
	if (!Number.isSafeInteger(expiresAt)) return { ok: false, reason: 'invalid_request' };
	const acquired = session.store.acquireRefreshLease({
		...lease,
		leaseDurationMs,
		nowMs: acquiredAt,
	});
	if (acquired !== 'acquired') return { ok: false, reason: acquired };
	const current = await session.readForRefresh({ ...lease, nowMs: nowMs() });
	if (!current.ok) return current;
	const config = await session.store.readOAuthClient({
		connectorId: current.credential.connectorId,
	});
	if (!config.ok) return config;
	const remaining = expiresAt - nowMs();
	if (remaining <= 0) return { ok: false, reason: 'lease_lost' };
	// The client lookup and DNS resolution both yield. Revalidate ownership immediately before send.
	let leaseLost = false;
	const response = await refreshOAuthAccessToken(
		{
			...options,
			timeoutMs: Math.min(remaining, options.timeoutMs ?? 15_000),
			fetch: async (url, init) => {
				const latest = await session.readForRefresh({ ...lease, nowMs: nowMs() });
				if (
					!latest.ok ||
					latest.credential.credentialVersion !== current.credential.credentialVersion ||
					nowMs() >= expiresAt
				) {
					leaseLost = true;
					throw new Error('Refresh lease lost before dispatch');
				}
				init.signal.throwIfAborted();
				return await options.fetch(url, init);
			},
		},
		{
			client: config.client,
			refreshToken: current.credential.refreshToken,
		},
	);
	if (leaseLost || nowMs() >= expiresAt) return { ok: false, reason: 'lease_lost' };
	if (!response.ok) {
		const failure =
			response.reason === 'invalid_grant' ? 'invalid_grant' : 'transient_upstream_error';
		const recorded = session.store.recordRefreshFailure({ ...lease, failure, nowMs: nowMs() });
		if (recorded !== 'recorded') return { ok: false, reason: recorded };
		await flushPendingHealthProjections(options);
		return response;
	}
	const { accessToken, refreshToken, accessExpiresAtMs } = response.tokenResponse;
	const written = await session.store.writeRefreshedCredential({
		...lease,
		refreshed: { accessToken, refreshToken, accessExpiresAtMs },
		nowMs: nowMs(),
	});
	if (written.ok) await flushPendingHealthProjections(options);
	return written;
}
