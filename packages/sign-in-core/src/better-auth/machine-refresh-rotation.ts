import type { GenericEndpointContext } from '@better-auth/core';
import { getOAuthProviderApi } from '@better-auth/oauth-provider';
import { APIError } from 'better-auth/api';
import { signJWT } from 'better-auth/plugins/jwt';
import { base64url } from 'jose';
import { z } from 'zod';

import type { MachineLoginProviderProps } from '#sign-in-core/better-auth/machine-login-provider-context';
import {
	decideAndValidateMachineGrant,
	machineTokenUnavailableError,
	type MachineGrant,
} from '#sign-in-core/better-auth/machine-token-contributor';
import { validateMachineTokenReleaseCandidate } from '#sign-in-core/better-auth/machine-token-release';
import { signInJwtOptions } from '#sign-in-core/better-auth/native-jwt-options';
import {
	decryptRefreshReplay,
	encryptRefreshReplay,
} from '#sign-in-core/better-auth/refresh-chains/refresh-replay-cipher';
import type {
	machineEnrollmentMetadataSchema,
	machineTokenResponseSchema,
} from '#sign-in-core/machine-login/machine-login-contracts';
import {
	MACHINE_ACCESS_TOKEN_TTL_SECONDS,
	MACHINE_REFRESH_TOKEN_TTL_SECONDS,
} from '#sign-in-core/machine-login/machine-token-policy';
import {
	decideRefreshChainTransition,
	type RefreshChainDecision,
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
} from '#sign-in-core/refresh-chains/refresh-chain-store';
import { readMachineEnrollmentClient } from '#sign-in-core/storage/machine-client-store';
import {
	machineRefreshClientIsEnabled,
	machineRefreshUserExists,
	refreshResourceIsEnabled,
	storedOAuthListIncludes,
} from '#sign-in-core/storage/machine-refresh-store';

const machineRefreshRouteSchema = z.object({
	grant_type: z.literal('refresh_token'),
	client_id: z.string(),
});
const machineRefreshRequestSchema = z.object({
	refresh_token: z.string().min(1).max(8192),
	resource: z.unknown().optional(),
	scope: z.unknown().optional(),
});
type MachineEnrollment = z.infer<typeof machineEnrollmentMetadataSchema>;
type MachineTokenResponse = z.infer<typeof machineTokenResponseSchema>;

export async function handleAtomicMachineRefresh(
	context: GenericEndpointContext,
	login: MachineLoginProviderProps,
): Promise<MachineTokenResponse | undefined> {
	const route = machineRefreshRouteSchema.safeParse(context.body);
	if (!route.success) return undefined;
	const { client_id: clientId } = route.data;
	try {
		const metadata = await readMachineEnrollmentClient({ ...login, clientId });
		if (metadata === null) return undefined;
		if (
			!(await machineRefreshClientIsEnabled({
				...login,
				clientId,
				organizationId: metadata.organizationId,
			}))
		)
			throw new APIError('BAD_REQUEST', { error: 'invalid_client' });
		const request = machineRefreshRequestSchema.safeParse(context.body);
		if (
			!request.success ||
			(request.data.scope !== undefined && request.data.scope !== 'offline_access')
		)
			throw new APIError('BAD_REQUEST', { error: 'invalid_request' });
		const { machineAudience } = login.configuration;
		if (
			(request.data.resource !== undefined && request.data.resource !== machineAudience) ||
			!(await refreshResourceIsEnabled({ ...login, clientId, audience: machineAudience }))
		)
			throw new APIError('BAD_REQUEST', { error: 'invalid_target' });
		const provider = getOAuthProviderApi(context, login.providerOptions(), 'refresh_token');
		const predecessor = await readRefreshToken(login.openDatabase, {
			token: await provider.hashToken(request.data.refresh_token, 'refresh_token'),
		});
		if (
			predecessor === null ||
			predecessor.clientId !== clientId ||
			predecessor.referenceId !== `${metadata.organizationId}:${metadata.enrollmentId}` ||
			!storedOAuthListIncludes(predecessor.scopes, 'offline_access') ||
			!storedOAuthListIncludes(predecessor.resources, machineAudience)
		)
			throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });

		const invalidateFamily = (): Promise<void> =>
			revokeRefreshChain({
				...login,
				chain: {
					kind: 'machine',
					enrollmentId: metadata.enrollmentId,
					userId: predecessor.userId,
				},
			});
		async function refuse(decision: RefreshChainDecision): Promise<never> {
			if (decision.kind === 'revoke-single-chain-and-refuse') await invalidateFamily();
			throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
		}
		const { decision, replay } = await decideMachineRefresh(login, metadata, predecessor);
		if (decision.kind === 'replay-successor-and-slide' && replay.kind === 'active-successor') {
			const grant = await decideAndValidateMachineGrant({
				login,
				family: metadata,
				onRefused: invalidateFamily,
			});
			const prepared = await prepareMachineRefreshResponse({
				context,
				login,
				grant,
				refreshToken: replay.refreshToken,
				userId: predecessor.userId,
			});
			const slid = await slideReplayedSuccessor({
				...login,
				chain: { kind: 'machine' },
				successorId: replay.successor.id,
				newExpiresAtMs: machineRefreshExpiresAtMs(prepared.issuedAt),
				nowMs: login.platform.clock.now(),
			});
			if (slid === 'failed') throw machineTokenUnavailableError();
			if (slid === 'lost-race') {
				// The successor was used between the read and the slide: this is a late reuse after all.
				const current = await readRefreshToken(login.openDatabase, { id: predecessor.id });
				return await refuse(
					current === null
						? { kind: 'refuse-invalid-grant' }
						: (await decideMachineRefresh(login, metadata, current)).decision,
				);
			}
			login.requestState.machineToken = grant.state;
			return prepared.body;
		}
		if (decision.kind !== 'rotate-active') return await refuse(decision);

		if (!(await machineRefreshUserExists(login.openDatabase, predecessor.userId)))
			throw new APIError('BAD_REQUEST', { error: 'invalid_request' });
		const grant = await decideAndValidateMachineGrant({ login, family: metadata });
		const refreshToken = newMachineCredential(login);
		const prepared = await prepareMachineRefreshResponse({
			context,
			login,
			grant,
			refreshToken,
			userId: predecessor.userId,
		});
		const successorId = login.platform.ids.nextId();
		const successorDigest = await provider.hashToken(refreshToken, 'refresh_token');
		const encryptedReplay = await encryptRefreshReplay(login.platform.crypto, login.secret, {
			kind: 'machine',
			chainId: metadata.enrollmentId,
			successorId,
			refreshToken,
			organizationId: metadata.organizationId,
			enrollmentId: metadata.enrollmentId,
		});
		const body = validateMachineTokenReleaseCandidate({
			...login,
			now: login.platform.clock.now,
			state: grant.state,
			body: prepared.body,
		});
		const result = await commitAtomicRefreshRotation({
			...login,
			chain: { kind: 'machine', chainId: metadata.enrollmentId },
			predecessorId: predecessor.id,
			successorId,
			successorDigest,
			encryptedReplay,
			createdAtMs: prepared.issuedAt * 1000,
			successorExpiresAtMs: machineRefreshExpiresAtMs(prepared.issuedAt),
			rotatedAtMs: login.platform.clock.now(),
		});
		if (result === 'failed') throw machineTokenUnavailableError();
		if (result === 'lost-race') {
			const winner = await readRefreshToken(login.openDatabase, { id: predecessor.id });
			const winning =
				winner === null ? null : (await decideMachineRefresh(login, metadata, winner)).replay;
			if (winning?.kind !== 'active-successor')
				throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
			login.requestState.machineToken = grant.state;
			return { ...body, refresh_token: winning.refreshToken };
		}
		login.requestState.machineToken = grant.state;
		return body;
	} catch (error) {
		if (error instanceof APIError) throw error;
		throw machineTokenUnavailableError();
	}
}

/** A machine's token is not key-bound here; its enrollment and central's decision bind it. */
async function decideMachineRefresh(
	login: MachineLoginProviderProps,
	metadata: MachineEnrollment,
	presented: RefreshTokenRow,
): Promise<{
	readonly decision: RefreshChainDecision;
	readonly replay: ActiveSuccessorReplay | { readonly kind: 'not-rotated' };
}> {
	const nowMs = login.platform.clock.now();
	if (presented.revoked === null)
		return {
			replay: { kind: 'not-rotated' },
			decision: decideRefreshChainTransition({
				nowMs,
				state: {
					kind: 'active',
					expiresAtMs: presented.expiresAt.getTime(),
					keyMatches: true,
					chainId: metadata.enrollmentId,
				},
			}),
		};
	const replay = await readActiveSuccessorReplay({
		openDatabase: login.openDatabase,
		decryptReplay: (stored) =>
			decryptRefreshReplay(login.platform.crypto, login.secret, stored, 'machine'),
		predecessor: presented,
		holder: { ...metadata, kind: 'machine' },
		nowMs,
	});
	return {
		replay,
		decision: decideRefreshChainTransition({ nowMs, state: replayedTokenState(replay, presented) }),
	};
}

function machineRefreshExpiresAtMs(issuedAtSeconds: number): number {
	return (issuedAtSeconds + MACHINE_REFRESH_TOKEN_TTL_SECONDS) * 1000;
}

async function prepareMachineRefreshResponse(props: {
	readonly context: GenericEndpointContext;
	readonly login: MachineLoginProviderProps;
	readonly grant: MachineGrant;
	readonly refreshToken: string;
	readonly userId: string;
}): Promise<{ readonly body: MachineTokenResponse; readonly issuedAt: number }> {
	const { login, grant } = props;
	const iat = Math.floor(login.platform.clock.now() / 1000);
	const exp = Math.min(iat + MACHINE_ACCESS_TOKEN_TTL_SECONDS, grant.state.grantExpiresAt);
	if (exp <= iat) throw machineTokenUnavailableError();
	const token = await signJWT(props.context, {
		options: signInJwtOptions(login),
		header: { typ: 'at+jwt' },
		payload: {
			...grant.claims,
			iss: login.issuer,
			sub: props.userId,
			aud: login.configuration.machineAudience,
			client_id: grant.state.clientId,
			azp: grant.state.clientId,
			scope: 'offline_access',
			iat,
			exp,
			jti: newMachineCredential(login),
		},
	}).catch(() => {
		throw machineTokenUnavailableError();
	});
	return {
		body: {
			access_token: token,
			refresh_token: props.refreshToken,
			expires_in: exp - iat,
			expires_at: exp,
			token_type: 'Bearer',
			scope: 'offline_access',
			machine_client_id: grant.state.clientId,
		},
		issuedAt: iat,
	};
}

function newMachineCredential(login: MachineLoginProviderProps): string {
	return base64url.encode(login.platform.crypto.getRandomValues(new Uint8Array(32)));
}
