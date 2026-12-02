import type { GenericEndpointContext } from '@better-auth/core';
import { getOAuthProviderApi } from '@better-auth/oauth-provider';
import { APIError } from 'better-auth/api';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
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
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import {
	machineEnrollmentMetadataSchema,
	type machineTokenResponseSchema,
} from '#sign-in-core/machine-login/machine-login-contracts';
import { MACHINE_ACCESS_TOKEN_TTL_SECONDS } from '#sign-in-core/machine-login/machine-token-policy';
import { readMachineEnrollmentClient } from '#sign-in-core/storage/machine-client-store';
import {
	commitMachineRefreshRotation,
	invalidateMachineRefreshFamily,
	machineRefreshClientIsEnabled,
	machineRefreshResourceIsEnabled,
	machineRefreshUserExists,
	readMachineRefreshToken,
	storedOAuthListIncludes,
	type MachineRefreshTokenRow,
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
const machineReplayEnvelopeSchema = z.strictObject({
	successorId: uuid7Schema,
	refreshToken: z.string().min(1),
	...machineEnrollmentMetadataSchema.pick({ organizationId: true, enrollmentId: true }).shape,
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
			!(await machineRefreshResourceIsEnabled({ ...login, clientId, machineAudience }))
		)
			throw new APIError('BAD_REQUEST', { error: 'invalid_target' });
		const provider = getOAuthProviderApi(context, login.providerOptions(), 'refresh_token');
		const predecessor = await readMachineRefreshToken(login.openDatabase, {
			token: await provider.hashToken(request.data.refresh_token, 'refresh_token'),
		});
		if (
			predecessor === null ||
			predecessor.clientId !== clientId ||
			predecessor.expiresAt.getTime() <= login.platform.clock.now() ||
			predecessor.referenceId !== `${metadata.organizationId}:${metadata.enrollmentId}` ||
			!storedOAuthListIncludes(predecessor.scopes, 'offline_access') ||
			!storedOAuthListIncludes(predecessor.resources, machineAudience)
		)
			throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });

		const family = { ...login, clientId, userId: predecessor.userId };
		const invalidateFamily = (): Promise<void> => invalidateMachineRefreshFamily(family);
		if (predecessor.revoked !== null) {
			const replay = await readMachineRefreshReplay(login, metadata, predecessor);
			if (replay === null) {
				await invalidateFamily();
				throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
			}
			const grant = await decideAndValidateMachineGrant({
				login,
				family: metadata,
				onRefused: invalidateFamily,
			});
			const prepared = await prepareMachineRefreshResponse({
				context,
				login,
				grant,
				refreshToken: replay,
				userId: predecessor.userId,
			});
			login.requestState.machineToken = grant.state;
			return prepared.body;
		}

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
		const encryptedReplay = await symmetricEncrypt({
			key: login.secret,
			data: JSON.stringify(
				machineReplayEnvelopeSchema.parse({
					successorId,
					refreshToken,
					organizationId: metadata.organizationId,
					enrollmentId: metadata.enrollmentId,
				}),
			),
		});
		const body = validateMachineTokenReleaseCandidate({
			...login,
			now: login.platform.clock.now,
			state: grant.state,
			body: prepared.body,
		});
		const result = await commitMachineRefreshRotation({
			...login,
			predecessorId: predecessor.id,
			successorId,
			successorDigest,
			encryptedReplay,
			issuedAtSeconds: prepared.issuedAt,
			rotatedAtMs: login.platform.clock.now(),
		});
		if (result === 'failed') throw machineTokenUnavailableError();
		if (result === 'lost-race') {
			const winner = await readMachineRefreshToken(login.openDatabase, { id: predecessor.id });
			const replay =
				winner === null ? null : await readMachineRefreshReplay(login, metadata, winner);
			if (replay === null) throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
			login.requestState.machineToken = grant.state;
			return { ...body, refresh_token: replay };
		}
		login.requestState.machineToken = grant.state;
		return body;
	} catch (error) {
		if (error instanceof APIError) throw error;
		throw machineTokenUnavailableError();
	}
}

async function readMachineRefreshReplay(
	login: MachineLoginProviderProps,
	metadata: MachineEnrollment,
	predecessor: MachineRefreshTokenRow,
): Promise<string | null> {
	if (
		predecessor.rotatedAt === null ||
		predecessor.rotationReplayExpiresAt === null ||
		predecessor.rotationReplayExpiresAt.getTime() < login.platform.clock.now() ||
		predecessor.rotationReplayResponse === null
	)
		return null;
	const decoded: unknown = JSON.parse(
		await symmetricDecrypt({
			key: login.secret,
			data: predecessor.rotationReplayResponse,
		}),
	);
	const envelope = machineReplayEnvelopeSchema.parse(decoded);
	if (
		envelope.organizationId !== metadata.organizationId ||
		envelope.enrollmentId !== metadata.enrollmentId
	)
		throw machineTokenUnavailableError();
	const successor = await readMachineRefreshToken(login.openDatabase, { id: envelope.successorId });
	return successor !== null &&
		successor.clientId === metadata.enrollmentId &&
		successor.userId === predecessor.userId &&
		successor.revoked === null &&
		successor.expiresAt.getTime() > login.platform.clock.now()
		? envelope.refreshToken
		: null;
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
