import { z } from 'zod';

import {
	mcpScopeSchema,
	pinnedHostSchema,
	wireCredentialStateOfVaultProjection,
	type CentralPortalRpcClient,
} from '#tool-vault-core/central-portal-rpc-contracts';
import type { RootKekRing } from '#tool-vault-core/root-kek-ring';
import {
	openOAuthStateV2,
	type OpenOAuthStateV2Result,
} from '#tool-vault-core/vault-capability-v2-sealing';
import type {
	ConsumeOAuthCeremonyProps,
	ConsumedOAuthCeremony,
	ConsumeOAuthCeremonyResult,
	PromoteOAuthCeremonyResult,
	StageOAuthCeremonyResultResult,
	ReadPendingCeremonyActivationResult,
} from '#tool-vault-core/vault-ceremony-store';
import type { VaultCredentialMaterial } from '#tool-vault-core/vault-credential-payload';
import {
	DEFAULT_REFRESH_LEASE_DURATION_MS,
	MIN_REFRESH_LEASE_DURATION_MS,
	MAX_REFRESH_LEASE_DURATION_MS,
	type ReadCredentialForRefreshProps,
	type WriteRefreshedCredentialResult,
	type ReadCredentialForRefreshResult,
} from '#tool-vault-core/vault-credential-store';
import {
	canonicalUuidV7Schema,
	invalidEntityIdentifier,
} from '#tool-vault-core/vault-entity-identifiers';
import type {
	ReadOAuthClientResult,
	VaultOAuthClientConfig,
} from '#tool-vault-core/vault-oauth-client-store';
import {
	exchangeAuthorizationCode,
	oauthRedirectUriSchema,
	refreshOAuthAccessToken,
	type AuthorizationCodeExchange,
	type OAuthRefreshRequest,
	type OAuthTokenEndpointOptions,
	type OAuthTokenResult,
	type VerifiedOAuthTokenResponse,
} from '#tool-vault-core/vault-oauth-protocol';
import type { OrgVaultSession } from '#tool-vault-core/vault-org-session';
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
	readonly vaultEnvironment: string;
	readonly rootKeyRing: RootKekRing;
	readonly orgVaults: { openSession(orgId: string): OrgVaultSession | Promise<OrgVaultSession> };
	readonly central: Pick<CentralPortalRpcClient, 'activateAccount'>;
	readonly resolveIdentity: OAuthProviderIdentityResolver;
}

type Failure<Result> = Extract<Result, { ok: false }>;
export type CeremonyActivationResult =
	| PromoteOAuthCeremonyResult
	| Failure<ReadPendingCeremonyActivationResult>
	| { readonly ok: false; readonly reason: 'central_sync_pending'; readonly ceremonyId: string }
	| { readonly ok: false; readonly reason: 'staleOrCancelledCeremony' | 'accountNotFound' };
export type OAuthCallbackResult =
	| CeremonyActivationResult
	| Failure<
			| OpenOAuthStateV2Result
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
	const pending = await session.readPendingCeremonyActivation({ ceremonyId });
	if (!pending.ok) return pending;
	const { activation } = pending;
	const { accountId, targetGeneration } = activation;
	const unconfirmed = { ok: false, reason: 'central_sync_pending', ceremonyId } as const;
	let reply;
	try {
		reply = await central.activateAccount({
			organizationId: session.store.orgId,
			accountId,
			ceremonyId,
			expectedPriorGeneration: activation.expectedPriorGeneration,
			targetGeneration,
			providerSubject: activation.providerSubject,
			grantedScopes: [...activation.grantedScopes],
			pinnedHosts: [...activation.pinnedHosts],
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
	const { sessionPersonId, state: sealedState, code, redirectUri } = parsed.data;
	const { nowMs, central } = options;
	const state = { sealedState, sessionPersonId };
	const opened = await openOAuthStateV2({
		keyRing: options.rootKeyRing,
		vaultEnvironment: options.vaultEnvironment,
		...state,
		nowMs: nowMs(),
	});
	if (!opened.ok) return opened;
	const session = await options.orgVaults.openSession(opened.state.orgId);
	if (session.store.orgId !== opened.state.orgId) return { ok: false, reason: 'org_mismatch' };
	const consumed = await consumeOAuthCeremonyForExchange({ session, ...state, nowMs: nowMs() });
	if (!consumed.ok) return consumed;
	const exchange = { ...consumed, code, redirectUri, sessionPersonId };
	const verified = await exchangeAndVerifyOAuthCallback(options, exchange);
	if (!verified.ok) return verified;
	const { ceremonyId } = consumed;
	const { material } = verified;
	return stageAndActivateOAuthCallback({ session, central, nowMs, ceremonyId, material });
}

type CeremonyForExchange = Pick<
	ConsumedOAuthCeremony,
	'ceremonyId' | 'connectorId' | 'pkceVerifier'
> & {
	readonly ok: true;
	readonly client: VaultOAuthClientConfig;
};

export async function consumeOAuthCeremonyForExchange({
	session,
	...request
}: ConsumeOAuthCeremonyProps & { readonly session: OrgVaultSession }): Promise<
	CeremonyForExchange | Failure<ConsumeOAuthCeremonyResult | ReadOAuthClientResult>
> {
	const consumed = await session.store.consumeOAuthCeremony(request);
	if (!consumed.ok) return consumed;
	const { connectorId, ceremonyId, pkceVerifier } = consumed.ceremony;
	const config = await session.store.readOAuthClient({ connectorId });
	if (!config.ok) return config;
	return { ok: true, ceremonyId, connectorId, pkceVerifier, client: config.client };
}

export async function exchangeAndVerifyOAuthCallback(
	options: OAuthTokenEndpointOptions & Pick<OAuthCallbackOptions, 'resolveIdentity'>,
	request: AuthorizationCodeExchange & {
		readonly connectorId: string;
		readonly sessionPersonId: string;
	},
): Promise<
	| { readonly ok: true; readonly material: VaultCredentialMaterial }
	| Failure<OAuthTokenResult | Awaited<ReturnType<OAuthProviderIdentityResolver>>>
> {
	const tokens = await exchangeAuthorizationCode(options, request);
	if (!tokens.ok) return tokens;
	const { connectorId, client, sessionPersonId } = request;
	const { tokenResponse } = tokens;
	const timeout = options.timeoutMs ?? 15_000;
	const signal = options.createDeadlineSignal?.(timeout) ?? AbortSignal.timeout(timeout);
	let identity;
	try {
		signal.throwIfAborted();
		identity = await options.resolveIdentity({ connectorId, client, tokenResponse, signal });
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
	return {
		ok: true,
		material: { ...verified.data, tokenType, accessToken, refreshToken, accessExpiresAtMs },
	};
}

export async function stageAndActivateOAuthCallback(
	context: ActivationContext & {
		readonly ceremonyId: string;
		readonly material: VaultCredentialMaterial;
	},
): Promise<Failure<StageOAuthCeremonyResultResult> | CeremonyActivationResult> {
	const { session, ceremonyId, material, nowMs } = context;
	const staged = await session.store.stageOAuthCeremonyResult({
		ceremonyId,
		material,
		nowMs: nowMs(),
	});
	if (!staged.ok) return staged;
	return activatePending(context, ceremonyId);
}

export type RetryPendingCeremoniesResult = {
	readonly ok: true;
	readonly results: readonly {
		readonly ceremonyId: string;
		readonly result: CeremonyActivationResult;
	}[];
};
export async function retryPendingCeremonyActivations(
	context: ActivationContext,
): Promise<RetryPendingCeremoniesResult> {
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
export type HealthFlushResult = {
	readonly ok: true;
	readonly acknowledged: number;
	readonly pending: number;
};

export async function flushPendingHealthProjections({
	session,
	central,
}: HealthContext): Promise<HealthFlushResult> {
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
	leaseDurationMs: z
		.int()
		.min(MIN_REFRESH_LEASE_DURATION_MS)
		.max(MAX_REFRESH_LEASE_DURATION_MS)
		.default(DEFAULT_REFRESH_LEASE_DURATION_MS),
});
export type SingleFlightRefreshRequest = z.input<typeof refreshRequest>;
type HeldRefreshLease = {
	readonly lease: Omit<ReadCredentialForRefreshProps, 'nowMs'>;
	readonly expiresAt: number;
};
type RefreshStore = Pick<HealthContext, 'session' | 'nowMs'>;
type RefreshExchange = OAuthRefreshRequest & { readonly expiresAt: number };
type RefreshOutcome = OAuthTokenResult | { readonly ok: false; readonly reason: 'lease_lost' };
type RefreshReadFailure =
	| Failure<ReadCredentialForRefreshResult | ReadOAuthClientResult>
	| {
			readonly ok: false;
			readonly reason: 'busy' | 'lease_id_reused' | 'unavailable' | 'invalid_request';
	  };
export type SingleFlightRefreshResult =
	| RefreshReadFailure
	| Failure<OAuthTokenResult>
	| WriteRefreshedCredentialResult;

export async function refreshCredentialSingleFlight(
	options: HealthContext & OAuthTokenEndpointOptions,
	request: SingleFlightRefreshRequest,
): Promise<SingleFlightRefreshResult> {
	const { session, nowMs, central } = options;
	const acquired = await acquireAndReadCredentialForRefresh({ session, request, nowMs });
	if (!acquired.ok) return acquired;
	const { lease, expiresAt, credentialVersion: expectedCredentialVersion } = acquired;
	const context = { session, nowMs, lease, expiresAt, expectedCredentialVersion };
	const revalidateLeaseBeforeSend = (): Promise<boolean> => verifyRefreshLeaseOwnership(context);
	const outcome = await executeOAuthRefreshExchange(
		{ ...options, revalidateLeaseBeforeSend },
		acquired,
	);
	return commitOAuthRefreshOutcome({ ...context, central, outcome });
}

export async function acquireAndReadCredentialForRefresh({
	session,
	nowMs,
	request,
}: RefreshStore & { readonly request: SingleFlightRefreshRequest }): Promise<
	| RefreshReadFailure
	| (OAuthRefreshRequest &
			HeldRefreshLease & { readonly ok: true; readonly credentialVersion: number })
> {
	const parsed = refreshRequest.safeParse(request);
	if (!parsed.success) return { ok: false, reason: 'invalid_request' };
	const { leaseDurationMs, ...lease } = parsed.data;
	const acquiredAt = nowMs();
	const expiresAt = acquiredAt + leaseDurationMs;
	if (!Number.isSafeInteger(expiresAt)) return { ok: false, reason: 'invalid_request' };
	const acquired = session.store.acquireRefreshLease({ ...parsed.data, nowMs: acquiredAt });
	if (acquired === 'invalid_lease_duration') return { ok: false, reason: 'invalid_request' };
	if (acquired !== 'acquired') return { ok: false, reason: acquired };
	const current = await session.readForRefresh({ ...lease, nowMs: nowMs() });
	if (!current.ok) {
		session.store.releaseRefreshLease({ ...lease, expectedLeaseExpiresAt: expiresAt });
		return current;
	}
	const { connectorId, credentialVersion, refreshToken } = current.credential;
	const config = await session.store.readOAuthClient({ connectorId });
	if (!config.ok) {
		session.store.releaseRefreshLease({ ...lease, expectedLeaseExpiresAt: expiresAt });
		return config;
	}
	return { ok: true, lease, expiresAt, credentialVersion, client: config.client, refreshToken };
}

export async function verifyRefreshLeaseOwnership(
	context: RefreshStore & HeldRefreshLease & { readonly expectedCredentialVersion: number },
): Promise<boolean> {
	const { session, lease, nowMs, expiresAt, expectedCredentialVersion } = context;
	if (!Number.isSafeInteger(expiresAt)) return false;
	const latest = await session.readForRefresh({ ...lease, nowMs: nowMs() });
	return (
		latest.ok &&
		latest.credential.credentialVersion === expectedCredentialVersion &&
		nowMs() < expiresAt
	);
}

/** Budget for the provider timeout plus two store round trips when choosing the lease duration. */
export async function executeOAuthRefreshExchange(
	options: OAuthTokenEndpointOptions & {
		readonly revalidateLeaseBeforeSend: () => Promise<boolean>;
	},
	request: RefreshExchange,
): Promise<RefreshOutcome> {
	const remaining = request.expiresAt - options.nowMs();
	if (remaining <= 0) return { ok: false, reason: 'lease_lost' };
	// The client lookup and DNS resolution both yield. Revalidate ownership immediately before send.
	let leaseLost = false;
	const response = await refreshOAuthAccessToken(
		{
			...options,
			timeoutMs: Math.min(remaining, options.timeoutMs ?? 15_000),
			fetch: async (url, init) => {
				if (!(await options.revalidateLeaseBeforeSend())) {
					leaseLost = true;
					throw new Error('Refresh lease lost before dispatch');
				}
				init.signal.throwIfAborted();
				return await options.fetch(url, init);
			},
		},
		request,
	);
	if (leaseLost) return { ok: false, reason: 'lease_lost' };
	return response;
}

export async function commitOAuthRefreshOutcome(
	context: HealthContext &
		HeldRefreshLease & {
			readonly outcome: RefreshOutcome;
			readonly expectedCredentialVersion?: number;
		},
): Promise<SingleFlightRefreshResult> {
	const { session, nowMs, lease, expiresAt, outcome } = context;
	if (!outcome.ok && outcome.reason === 'lease_lost') return outcome;
	if (!Number.isSafeInteger(expiresAt)) return { ok: false, reason: 'lease_lost' };
	// A rotated token can arrive after expiry. Match the acquisition at storage time.
	const acquisition = {
		...lease,
		expectedLeaseExpiresAt: expiresAt,
		...(context.expectedCredentialVersion === undefined
			? {}
			: { expectedCredentialVersion: context.expectedCredentialVersion }),
	};
	if (!outcome.ok) {
		const failure =
			outcome.reason === 'invalid_grant' ? 'invalid_grant' : 'transient_upstream_error';
		const recorded = session.store.recordRefreshFailure({
			...acquisition,
			failure,
			nowMs: nowMs(),
		});
		if (recorded !== 'recorded') return { ok: false, reason: recorded };
		await flushPendingHealthProjections(context);
		return outcome;
	}
	const { accessToken, refreshToken, accessExpiresAtMs } = outcome.tokenResponse;
	const written = await session.store.writeRefreshedCredential({
		...acquisition,
		refreshed: { accessToken, refreshToken, accessExpiresAtMs },
		liveNowMs: nowMs,
		nowMs: nowMs(),
	});
	if (written.ok) await flushPendingHealthProjections(context);
	return written;
}
