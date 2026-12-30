import type { GenericEndpointContext } from '@better-auth/core';
import { decodeBasicCredentials } from '@better-auth/core/oauth2';
import {
	getOAuthProviderApi,
	type OAuthOptions,
	type OAuthProviderApi,
	type Scope,
} from '@better-auth/oauth-provider';
import { APIError } from 'better-auth/api';
import { z } from 'zod';

import {
	invalidGrantError,
	issueSlidingPersonCliClaims,
	newPersonCliCredential,
	refreshTemporarilyUnavailableError,
	signPersonCliAccessToken,
	verifyPersonCliTokenProof,
	type PersonCliTokenResponse,
} from '#sign-in-core/better-auth/refresh-chains/person-cli-access-token';
import {
	decryptRefreshReplay,
	encryptRefreshReplay,
} from '#sign-in-core/better-auth/refresh-chains/refresh-replay-cipher';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import { uuid7Schema, type SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import type { PersonFleetAuthorizationSnapshot } from '#sign-in-core/organizations/person-fleet-issuance';
import { runPersonCliLoginBackfill } from '#sign-in-core/refresh-chains/person-cli-login-backfill';
import {
	decideRefreshChainTransition,
	type RefreshChainDecision,
	type RefreshChainTokenState,
} from '#sign-in-core/refresh-chains/refresh-chain-machine';
import {
	commitAtomicRefreshRotation,
	readActiveSuccessorReplay,
	readRefreshToken,
	replayedTokenState,
	revokeRefreshChain,
	slideReplayedSuccessor,
	type ActiveSuccessorReplay,
	type RefreshTokenRow,
	type RotatedRefreshChain,
} from '#sign-in-core/refresh-chains/refresh-chain-store';
import { refreshResourceIsEnabled } from '#sign-in-core/storage/machine-refresh-store';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import type { SignInStore } from '#sign-in-core/storage/models/sign-in-store';

export interface PersonCliRefreshProps {
	readonly configuration: Pick<
		SignInConfiguration,
		'issuer' | 'centralAdminAudience' | 'ownerFleetCliClientId' | 'accessTokenSeconds'
	>;
	readonly platform: Pick<SignInPlatform, 'clock' | 'crypto' | 'ids' | 'runAtomically' | 'log'>;
	readonly openDatabase: SignInDatabaseFactory;
	readonly store: Pick<SignInStore, 'authorizations'>;
	readonly secret: string;
	readonly providerOptions: () => OAuthOptions<Scope[]>;
}

const tokenRouteSchema = z.object({ grant_type: z.string(), client_id: z.string().optional() });
const refreshFormSchema = z.object({
	refresh_token: z.string().min(1).max(8192),
	resource: z.string().optional(),
	scope: z.string().optional(),
});
const storedListSchema = z.array(z.string());
const storedConfirmationSchema = z.object({ jkt: z.string().min(1) });

function basicClientId(context: GenericEndpointContext): string | undefined {
	const authorization = context.headers?.get('authorization');
	if (!authorization || !/^Basic +/iu.test(authorization)) return undefined;
	try {
		return decodeBasicCredentials(authorization).clientId;
	} catch {
		return undefined;
	}
}

/** Whether the request names the CLI's client in either place the provider would read it. */
function namesPersonCliClient(
	context: GenericEndpointContext,
	props: PersonCliRefreshProps,
	clientId: string | undefined,
): boolean {
	const { ownerFleetCliClientId } = props.configuration;
	return clientId === ownerFleetCliClientId || basicClientId(context) === ownerFleetCliClientId;
}

/**
 * Refreshes a person's CLI login. The provider's own rotation is never reached for this client:
 * it answers one reused token by ending every login that person has. Undefined leaves the
 * request to the provider.
 */
export async function handleAtomicPersonCliRefresh(
	context: GenericEndpointContext,
	props: PersonCliRefreshProps,
): Promise<PersonCliTokenResponse | undefined> {
	const route = tokenRouteSchema.safeParse(context.body);
	// The provider trims the grant before it dispatches, so a padded one must match here too.
	if (!route.success || route.data.grant_type.trim() !== 'refresh_token') return undefined;
	if (!namesPersonCliClient(context, props, route.data.client_id)) return undefined;
	try {
		return await refreshPersonCliLogin(context, props);
	} catch (error) {
		if (error instanceof APIError && error.statusCode < 500) throw error;
		throw refreshTemporarilyUnavailableError();
	}
}

interface PresentedRefresh {
	readonly context: GenericEndpointContext;
	readonly props: PersonCliRefreshProps;
	readonly provider: OAuthProviderApi;
	readonly dpopJkt: string;
	readonly predecessor: RefreshTokenRow;
	/** The scopes this answer names: the stored ones, or the fewer the request asked for. */
	readonly scopes: readonly string[];
}

async function refreshPersonCliLogin(
	context: GenericEndpointContext,
	props: PersonCliRefreshProps,
): Promise<PersonCliTokenResponse> {
	const { configuration } = props;
	const form = refreshFormSchema.safeParse(context.body);
	if (!form.success || context.headers?.has('authorization') || context.headers?.get('cookie'))
		throw new APIError('BAD_REQUEST', { error: 'invalid_request' });
	const provider = getOAuthProviderApi(context, props.providerOptions(), 'refresh_token');
	const { client } = await provider.authenticateClient({ requireCredentials: false });
	if (client.clientId !== configuration.ownerFleetCliClientId || client.disabled)
		throw new APIError('BAD_REQUEST', { error: 'invalid_client' });
	const audience = configuration.centralAdminAudience;
	if (
		(form.data.resource !== undefined && form.data.resource !== audience) ||
		!(await refreshResourceIsEnabled({
			openDatabase: props.openDatabase,
			clientId: client.clientId,
			audience,
		}))
	)
		throw new APIError('BAD_REQUEST', { error: 'invalid_target' });
	const dpopJkt = await verifyPersonCliTokenProof({
		context,
		issuer: configuration.issuer,
		platform: props.platform,
	});
	const predecessor = await readRefreshToken(props.openDatabase, {
		token: await provider.hashToken(form.data.refresh_token, 'refresh_token'),
	});
	if (predecessor === null || predecessor.clientId !== client.clientId) throw invalidGrantError();
	const storedScopes = storedListSchema.parse(JSON.parse(predecessor.scopes));
	if (
		!storedScopes.includes('offline_access') ||
		!storedListSchema.parse(JSON.parse(predecessor.resources ?? '[]')).includes(audience)
	)
		throw invalidGrantError();
	const scopes = form.data.scope?.split(' ') ?? storedScopes;
	if (!scopes.every((scope) => storedScopes.includes(scope)))
		throw new APIError('BAD_REQUEST', { error: 'invalid_scope' });
	return answerPresentedToken({ context, props, provider, dpopJkt, predecessor, scopes });
}

async function answerPresentedToken(presented: PresentedRefresh): Promise<PersonCliTokenResponse> {
	const { predecessor } = presented;
	const { decision, replay } = await decidePersonCliRefresh(presented, predecessor);
	switch (decision.kind) {
		case 'rotate-active':
			// Decided again on the row the adoption left: another request may have used it meanwhile.
			return awaitsLoginAdoption(predecessor)
				? answerPresentedToken({
						...presented,
						predecessor: await adoptWaitingToken(presented.props, predecessor.id),
					})
				: rotateActiveToken(presented);
		case 'replay-successor-and-slide':
			if (replay.kind !== 'active-successor') throw refreshTemporarilyUnavailableError();
			return replaySuccessor(presented, replay);
		case 'refuse-dpop-proof':
			throw new APIError('BAD_REQUEST', { error: 'invalid_dpop_proof' });
		case 'revoke-single-chain-and-refuse':
		case 'refuse-invalid-grant':
			return refuseRefresh(presented, decision);
		default:
			return decision satisfies never;
	}
}

/** Whether the version before 0009 wrote this token and the login adoption has yet to look at it. */
function awaitsLoginAdoption(row: RefreshTokenRow): boolean {
	return row.revoked === null && row.chainId === null && row.legacyAdoptionState === 'pending';
}

/**
 * Runs the login adoption for a token still waiting for it, and never returns one that still is.
 * Such a login was approved for one organization, and the browser may have switched to another
 * since, so only a token the adoption defers may take the browser's.
 */
async function adoptWaitingToken(
	{ openDatabase, platform }: PersonCliRefreshProps,
	rowId: string,
): Promise<RefreshTokenRow> {
	const adoption = await runPersonCliLoginBackfill({ openDatabase, platform });
	if (adoption.kind === 'store-unavailable') throw refreshTemporarilyUnavailableError();
	const current = await readRefreshToken(openDatabase, { id: rowId });
	if (current === null) throw invalidGrantError();
	if (awaitsLoginAdoption(current)) throw refreshTemporarilyUnavailableError();
	return current;
}

function storedProofKeyMatches(row: RefreshTokenRow, dpopJkt: string): boolean {
	const confirmation = storedConfirmationSchema.safeParse(JSON.parse(row.confirmation ?? 'null'));
	return confirmation.success && confirmation.data.jkt === dpopJkt;
}

/** Reads what the row is now and decides on it; a lost race asks again with the row re-read. */
async function decidePersonCliRefresh(
	{ props, dpopJkt }: Pick<PresentedRefresh, 'props' | 'dpopJkt'>,
	row: RefreshTokenRow | null,
): Promise<{
	readonly decision: RefreshChainDecision;
	readonly replay: ActiveSuccessorReplay | { readonly kind: 'not-rotated' };
}> {
	const nowMs = props.platform.clock.now();
	const decided = (
		state: RefreshChainTokenState,
		replay: ActiveSuccessorReplay | { readonly kind: 'not-rotated' } = { kind: 'not-rotated' },
	): Awaited<ReturnType<typeof decidePersonCliRefresh>> => ({
		decision: decideRefreshChainTransition({ state, nowMs }),
		replay,
	});
	if (row === null) return decided({ kind: 'missing' });
	const keyMatches = storedProofKeyMatches(row, dpopJkt);
	if (row.revoked === null)
		return decided({
			kind: 'active',
			expiresAtMs: row.expiresAt.getTime(),
			keyMatches,
			chainId: row.chainId,
		});
	// Revoked without a rotation: the chain ended before this service could name it.
	if (row.rotatedAt === null) return decided({ kind: 'revoked', chainId: row.chainId });
	const replay: ActiveSuccessorReplay = keyMatches
		? await readActiveSuccessorReplay({
				openDatabase: props.openDatabase,
				decryptReplay: (stored) =>
					decryptRefreshReplay(props.platform.crypto, props.secret, stored, 'person-cli'),
				predecessor: row,
				holder: { kind: 'person-cli', dpopJkt },
				nowMs,
			})
		: { kind: 'key-mismatch' };
	return decided(replayedTokenState(replay, row), replay);
}

async function refuseRefresh(
	{ props, predecessor }: Pick<PresentedRefresh, 'props' | 'predecessor'>,
	decision: RefreshChainDecision,
): Promise<never> {
	if (decision.kind === 'revoke-single-chain-and-refuse')
		await revokeRefreshChain({
			openDatabase: props.openDatabase,
			platform: props.platform,
			chain: {
				kind: 'person-cli',
				rowId: predecessor.id,
				chainId: decision.chainId,
				nowMs: props.platform.clock.now(),
			},
		});
	throw invalidGrantError();
}

function availableSnapshot(
	result: SignInStoreResult<PersonFleetAuthorizationSnapshot | null>,
): PersonFleetAuthorizationSnapshot | null {
	if (result.kind === 'store-unavailable') throw refreshTemporarilyUnavailableError();
	return result.value;
}

/** Checks one existing login's live authority and signs its next access token. */
async function signForLogin(
	{ context, props, predecessor, dpopJkt, scopes }: PresentedRefresh,
	loginId: string,
): Promise<
	Awaited<ReturnType<typeof signPersonCliAccessToken>> & {
		readonly snapshotAtMs: number;
		readonly loginExpiresAtMs: number;
		readonly organizationId: string;
	}
> {
	const snapshotAt = props.platform.clock.now();
	const snapshot = availableSnapshot(
		await props.store.authorizations.readPersonCliLoginSnapshot(predecessor.userId, loginId),
	);
	const { claims, loginExpiresAtMs } = issueSlidingPersonCliClaims({
		snapshot,
		snapshotAt,
		accessTokenSeconds: props.configuration.accessTokenSeconds,
		...(snapshot === null ? {} : { currentLoginExpiresAtMs: snapshot.sessionExpiresAt }),
	});
	const signed = await signPersonCliAccessToken({
		context,
		configuration: props.configuration,
		platform: props.platform,
		personId: predecessor.userId,
		loginId,
		dpopJkt,
		scopes,
		claims,
	});
	return {
		...signed,
		snapshotAtMs: snapshotAt,
		loginExpiresAtMs,
		organizationId: claims.organization_id,
	};
}

/** The client never received the successor, or lost it: hand out the same one and slide it. */
async function replaySuccessor(
	presented: PresentedRefresh,
	replay: Extract<ActiveSuccessorReplay, { kind: 'active-successor' }>,
): Promise<PersonCliTokenResponse> {
	const { props, predecessor } = presented;
	const signed = await signForLogin(presented, replay.chainId);
	const slid = await slideReplayedSuccessor({
		openDatabase: props.openDatabase,
		platform: props.platform,
		chain: { kind: 'person-cli', chainId: replay.chainId, snapshotAtMs: signed.snapshotAtMs },
		successorId: replay.successor.id,
		newExpiresAtMs: signed.loginExpiresAtMs,
		nowMs: props.platform.clock.now(),
	});
	if (slid === 'failed') throw refreshTemporarilyUnavailableError();
	if (slid === 'committed') return { ...signed.body, refresh_token: replay.refreshToken };
	// The successor was used, or the login ended, between the read and the slide.
	const current = await readRefreshToken(props.openDatabase, { id: predecessor.id });
	return refuseRefresh(presented, (await decidePersonCliRefresh(presented, current)).decision);
}

async function rotateActiveToken(presented: PresentedRefresh): Promise<PersonCliTokenResponse> {
	const { props, provider, predecessor, dpopJkt } = presented;
	const { chain, signed } =
		predecessor.chainId === null
			? await adoptUnownedToken(presented)
			: await continueLogin(presented, predecessor.chainId);
	const chainId = chain.kind === 'person-cli-adoption' ? chain.login.id : chain.chainId;
	const refreshToken = newPersonCliCredential(props.platform);
	const successorId = props.platform.ids.nextId();
	const outcome = await commitAtomicRefreshRotation({
		openDatabase: props.openDatabase,
		platform: props.platform,
		chain,
		predecessorId: predecessor.id,
		successorId,
		successorDigest: await provider.hashToken(refreshToken, 'refresh_token'),
		encryptedReplay: await encryptRefreshReplay(props.platform.crypto, props.secret, {
			kind: 'person-cli',
			chainId: uuid7Schema.parse(chainId),
			successorId,
			refreshToken,
			organizationId: uuid7Schema.parse(signed.organizationId),
			dpopJkt,
		}),
		createdAtMs: signed.issuedAt * 1000,
		rotatedAtMs: props.platform.clock.now(),
		successorExpiresAtMs: signed.loginExpiresAtMs,
	});
	if (outcome === 'failed') throw refreshTemporarilyUnavailableError();
	if (outcome === 'committed') return { ...signed.body, refresh_token: refreshToken };
	const winner = await readRefreshToken(props.openDatabase, { id: predecessor.id });
	const { replay } = await decidePersonCliRefresh(presented, winner);
	if (replay.kind === 'active-successor') {
		// A concurrent adoption named the login first, so the token must name that login as well.
		const { body } =
			replay.chainId === chainId ? signed : await signForLogin(presented, replay.chainId);
		return { ...body, refresh_token: replay.refreshToken };
	}
	// Still unused, but the login adoption gave it a login meanwhile or has yet to: a retry finds it.
	if (
		winner !== null &&
		winner.revoked === null &&
		(winner.chainId !== predecessor.chainId || awaitsLoginAdoption(winner))
	)
		throw refreshTemporarilyUnavailableError();
	throw invalidGrantError();
}

type PreparedRotation = {
	readonly chain: Exclude<RotatedRefreshChain, { kind: 'machine' }>;
	readonly signed: Omit<Awaited<ReturnType<typeof signForLogin>>, 'snapshotAtMs'>;
};

async function continueLogin(
	presented: PresentedRefresh,
	chainId: string,
): Promise<PreparedRotation> {
	const signed = await signForLogin(presented, chainId);
	return { signed, chain: { kind: 'person-cli', chainId, snapshotAtMs: signed.snapshotAtMs } };
}

/**
 * A token from before 0009 whose organization the login adoption could not be sure of. Its
 * browser session must still be live, and names the organization exactly as it did before.
 */
async function adoptUnownedToken({
	context,
	props,
	predecessor,
	dpopJkt,
	scopes,
}: PresentedRefresh): Promise<PreparedRotation> {
	if (predecessor.sessionId === null) throw invalidGrantError();
	const snapshotAt = props.platform.clock.now();
	const snapshot = availableSnapshot(
		await props.store.authorizations.readPersonFleetSnapshot(
			predecessor.userId,
			predecessor.sessionId,
		),
	);
	const { claims, loginExpiresAtMs } = issueSlidingPersonCliClaims({
		snapshot,
		snapshotAt,
		accessTokenSeconds: props.configuration.accessTokenSeconds,
	});
	const loginId = props.platform.ids.nextId();
	const signed = await signPersonCliAccessToken({
		context,
		configuration: props.configuration,
		platform: props.platform,
		personId: predecessor.userId,
		loginId,
		dpopJkt,
		scopes,
		claims,
	});
	return {
		signed: { ...signed, loginExpiresAtMs, organizationId: claims.organization_id },
		chain: {
			kind: 'person-cli-adoption',
			login: {
				id: loginId,
				userId: predecessor.userId,
				clientId: predecessor.clientId,
				organizationId: claims.organization_id,
				dpopJkt,
				confirmation: snapshot?.confirmation ?? { kind: 'unconfirmed' },
				approvingSessionId: predecessor.sessionId,
				sourceDeviceCodeId: null,
				expiresAtMs: loginExpiresAtMs,
				createdAtMs: snapshotAt,
			},
		},
	};
}

/**
 * Ends the one CLI login a refresh token belongs to. Holding the token is the authority. The
 * provider's own revocation is never reached for the CLI's client, because it answers an already
 * rotated token by ending every login that person has. Undefined leaves the request to it.
 */
export async function handlePersonCliRevocation(
	context: GenericEndpointContext,
	props: PersonCliRefreshProps,
): Promise<Response | undefined> {
	const form = z
		.object({ token: z.string().min(1), client_id: z.string().optional() })
		.safeParse(context.body);
	if (!form.success) return undefined;
	try {
		const provider = getOAuthProviderApi(context, props.providerOptions());
		const presented = await readRefreshToken(props.openDatabase, {
			token: await provider.hashToken(form.data.token, 'refresh_token'),
		});
		if (presented?.clientId === props.configuration.ownerFleetCliClientId)
			await revokeRefreshChain({
				openDatabase: props.openDatabase,
				platform: props.platform,
				chain: {
					kind: 'person-cli',
					rowId: presented.id,
					chainId: presented.chainId,
					nowMs: props.platform.clock.now(),
				},
			});
		else if (!namesPersonCliClient(context, props, form.data.client_id)) return undefined;
	} catch {
		throw refreshTemporarilyUnavailableError();
	}
	// An unknown token is already not usable, so it gets the same empty answer (RFC 7009 2.2).
	return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
}
