import type { GenericEndpointContext } from '@better-auth/core';
import { createDpopReplayStore, isDpopProofError, verifyDpopProof } from '@better-auth/core/oauth2';
import { APIError } from 'better-auth/api';
import { signJWT } from 'better-auth/plugins/jwt';
import { base64url } from 'jose';

import { fleetPermissionsForRole } from '#sign-in-core/better-auth/fleet-permission-policy';
import { signInJwtOptions } from '#sign-in-core/better-auth/native-jwt-options';
import { replayStoreCoveringLastAcceptedSecond } from '#sign-in-core/better-auth/person-link-mint-edge';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import type { PersonFleetApplicationClaims } from '#sign-in-core/contracts/person-fleet-token';
import {
	epochMillisecondsSchema,
	type EpochMilliseconds,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import {
	PERSON_CLI_LOGIN_SLIDING_TTL_SECONDS,
	REFRESH_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS,
} from '#sign-in-core/machine-login/machine-token-policy';
import { fleetPermissionPolicyDigest } from '#sign-in-core/organizations/fleet-permission-policy-digest';
import {
	decidePersonFleetIssuance,
	type PersonFleetAuthorizationSnapshot,
	type PersonFleetIssuanceRefusal,
} from '#sign-in-core/organizations/person-fleet-issuance';
import { decidePersonFleetRelease } from '#sign-in-core/response-release/person-fleet-release';

export interface PersonCliTokenResponse {
	readonly access_token: string;
	readonly refresh_token: string;
	readonly expires_in: number;
	readonly expires_at: number;
	readonly token_type: 'DPoP';
	readonly scope: string;
}

/** A fault in this service: the caller keeps its credential and asks again. */
export function refreshTemporarilyUnavailableError(): APIError {
	return new APIError(
		'SERVICE_UNAVAILABLE',
		{ error: 'temporarily_unavailable' },
		{
			'retry-after': String(REFRESH_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS),
			'cache-control': 'no-store',
		},
	);
}

export function invalidGrantError(): APIError {
	return new APIError('BAD_REQUEST', { error: 'invalid_grant' });
}

/** The token endpoint's proof of the CLI's own ES256 key; returns that key's thumbprint. */
export async function verifyPersonCliTokenProof(props: {
	readonly context: GenericEndpointContext;
	readonly issuer: string;
	readonly platform: Pick<SignInPlatform, 'clock'>;
}): Promise<string> {
	const proofJwt = props.context.headers?.get('dpop')?.trim();
	if (!proofJwt || proofJwt.includes(','))
		throw new APIError('BAD_REQUEST', { error: 'invalid_dpop_proof' });
	const verified = await verifyDpopProof({
		proofJwt,
		method: 'POST',
		url: new URL('/api/auth/oauth2/token', props.issuer).href,
		nowSeconds: Math.floor(props.platform.clock.now() / 1000),
		signingAlgorithms: ['ES256'],
		replayStore: replayStoreCoveringLastAcceptedSecond(
			createDpopReplayStore(props.context.context.internalAdapter),
		),
	}).catch((error: unknown) => {
		if (isDpopProofError(error)) throw new APIError('BAD_REQUEST', { error: 'invalid_dpop_proof' });
		throw error;
	});
	return verified.jkt;
}

/**
 * The claims of a token for a login that now expires thirty days after `snapshotAt`, or later if
 * it already did. The authority that was read must itself still be live at `snapshotAt`: sliding
 * never revives an expired login or browser session.
 */
export function issueSlidingPersonCliClaims(props: {
	readonly snapshot: PersonFleetAuthorizationSnapshot | null;
	readonly snapshotAt: EpochMilliseconds;
	readonly accessTokenSeconds: number;
	/** The login's own expiry when one exists; a browser session's never lengthens a login. */
	readonly currentLoginExpiresAtMs?: number;
}): { readonly claims: PersonFleetApplicationClaims; readonly loginExpiresAtMs: number } {
	const { snapshot, snapshotAt } = props;
	if (snapshot === null || snapshot.sessionExpiresAt <= snapshotAt) throw invalidGrantError();
	const loginExpiresAtMs = epochMillisecondsSchema.parse(
		Math.max(
			props.currentLoginExpiresAtMs ?? 0,
			snapshotAt + PERSON_CLI_LOGIN_SLIDING_TTL_SECONDS * 1000,
		),
	);
	const issuance = decidePersonFleetIssuance({
		snapshot: { ...snapshot, sessionExpiresAt: loginExpiresAtMs },
		snapshotAt,
		tokenLifetimeMilliseconds: props.accessTokenSeconds * 1000,
		loadedPolicyDigest: fleetPermissionPolicyDigest,
		permissionsForRole: fleetPermissionsForRole,
	});
	if (issuance.kind === 'refused') throw personCliIssuanceRefusalError(issuance.reason);
	return { claims: issuance.claims, loginExpiresAtMs };
}

/**
 * Ended authority refuses the login. A policy, role or window this build cannot sign is a fault
 * between deployments, never the person's sign-out: the CLI keeps its credential and asks again.
 */
function personCliIssuanceRefusalError(reason: PersonFleetIssuanceRefusal): APIError {
	switch (reason) {
		case 'no-session':
		case 'session-expired':
		case 'no-organization':
		case 'no-membership':
		case 'subject-missing':
		case 'subject-inactive':
		case 'organization-fence-missing':
		case 'organization-inactive':
			return new APIError('BAD_REQUEST', { error: 'invalid_grant', message: reason });
		case 'policy-mismatch':
		case 'unknown-role':
		case 'invalid-window':
			return refreshTemporarilyUnavailableError();
		default:
			return reason satisfies never;
	}
}

interface PersonCliSigningProps {
	readonly context: GenericEndpointContext;
	readonly configuration: Pick<
		SignInConfiguration,
		'issuer' | 'centralAdminAudience' | 'ownerFleetCliClientId' | 'accessTokenSeconds'
	>;
	readonly platform: Pick<SignInPlatform, 'clock' | 'crypto'>;
}

/** Signs a person-fleet token for one login and checks it could be released before any write. */
export async function signPersonCliAccessToken(
	props: PersonCliSigningProps & {
		readonly personId: string;
		readonly loginId: string;
		readonly dpopJkt: string;
		readonly scopes: readonly string[];
		readonly claims: PersonFleetApplicationClaims;
	},
): Promise<{
	readonly body: Omit<PersonCliTokenResponse, 'refresh_token'>;
	readonly issuedAt: number;
}> {
	const { configuration } = props;
	const iat = Math.floor(props.platform.clock.now() / 1000);
	const exp = iat + configuration.accessTokenSeconds;
	const scope = props.scopes.join(' ');
	const token = await signReleasablePersonCliPayload(props, {
		...props.claims,
		iss: configuration.issuer,
		sub: props.personId,
		sid: props.loginId,
		aud: configuration.centralAdminAudience,
		client_id: configuration.ownerFleetCliClientId,
		azp: configuration.ownerFleetCliClientId,
		scope,
		iat,
		exp,
		jti: newPersonCliCredential(props.platform),
		cnf: { jkt: props.dpopJkt },
	});
	return {
		body: {
			access_token: token,
			expires_in: exp - iat,
			expires_at: exp,
			token_type: 'DPoP',
			scope,
		},
		issuedAt: iat,
	};
}

export async function signReleasablePersonCliPayload(
	props: PersonCliSigningProps,
	payload: Readonly<Record<string, unknown>>,
): Promise<string> {
	const token = await signJWT(props.context, {
		options: signInJwtOptions(props.configuration),
		header: { typ: 'at+jwt' },
		payload: { ...payload },
	}).catch(() => {
		throw refreshTemporarilyUnavailableError();
	});
	const release = decidePersonFleetRelease({
		signedClaims: payload,
		now: props.platform.clock.now(),
	});
	if (release.kind === 'refused') throw personFleetReleaseRefusalError(release.reason);
	return token;
}

function personFleetReleaseRefusalError(
	reason: Extract<ReturnType<typeof decidePersonFleetRelease>, { kind: 'refused' }>['reason'],
): APIError {
	return reason === 'snapshot-elapsed' || reason === 'native-expired'
		? refreshTemporarilyUnavailableError()
		: invalidGrantError();
}

export function newPersonCliCredential(platform: Pick<SignInPlatform, 'crypto'>): string {
	return base64url.encode(platform.crypto.getRandomValues(new Uint8Array(32)));
}
