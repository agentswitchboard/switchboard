import type { BetterAuthPlugin } from '@better-auth/core';
import {
	DEVICE_CODE_GRANT_TYPE,
	extendOAuthProvider,
	type OAuthExtensionGrantHandlerInput,
	type OAuthTokenResponse,
	type OAuthProviderExtension,
} from '@better-auth/oauth-provider';
import { APIError } from 'better-auth/api';
import { z } from 'zod';

import { redeemMachineDeviceGrant } from '#sign-in-core/better-auth/machine-login-plugin';
import type { MachineLoginProviderProps } from '#sign-in-core/better-auth/machine-login-provider-context';
import { personCliDeviceEndpoints } from '#sign-in-core/better-auth/person-cli-device-decisions';
import type { SignInProviderProps } from '#sign-in-core/better-auth/provider-configuration';
import {
	invalidGrantError,
	issueSlidingPersonCliClaims,
	newPersonCliCredential,
	refreshTemporarilyUnavailableError,
	signPersonCliAccessToken,
	verifyPersonCliTokenProof,
} from '#sign-in-core/better-auth/refresh-chains/person-cli-access-token';
import {
	PERSON_CLI_DEVICE_SCOPE,
	personCliDeviceTokenRequestSchema,
} from '#sign-in-core/cli-device-login/person-cli-device-contracts';
import { decidePersonCliDevicePoll } from '#sign-in-core/cli-device-login/person-cli-device-rules';
import { redeemDeviceCodeIntoPersonCliLogin } from '#sign-in-core/refresh-chains/person-cli-login-creation';
import {
	readPersonCliDeviceCodeByDeviceCode,
	recordPersonCliDevicePoll,
} from '#sign-in-core/storage/person-cli-device-code-store';

export function createPersonCliDevicePlugin(
	props: SignInProviderProps,
	machine: MachineLoginProviderProps | undefined,
): BetterAuthPlugin {
	// Owner bootstrap initializes these same plugins twice. Registration is idempotent by object identity.
	const extension: OAuthProviderExtension = {
		metadata: ({ ctx }) => ({
			device_authorization_endpoint: ctx.context.baseURL + '/device/code',
		}),
		grants: {
			[DEVICE_CODE_GRANT_TYPE]: (input) => {
				const body = z.object({ client_id: z.string() }).safeParse(input.ctx.body);
				if (body.success) {
					if (body.data.client_id === props.configuration.ownerFleetCliClientId)
						return redeemPersonCliDeviceGrant(input, props);
					if (machine && body.data.client_id === machine.configuration.routerClientId)
						return redeemMachineDeviceGrant(machine, input);
				}
				throw new APIError('BAD_REQUEST', { error: 'invalid_client' });
			},
		},
	};
	return {
		id: 'person-cli-device',
		endpoints: personCliDeviceEndpoints(props),
		init(context) {
			extendOAuthProvider(context, extension);
		},
	};
}

async function redeemPersonCliDeviceGrant(
	{ ctx, provider }: OAuthExtensionGrantHandlerInput,
	props: SignInProviderProps,
): Promise<OAuthTokenResponse> {
	const { configuration, platform, openDatabase } = props;
	const parsed = personCliDeviceTokenRequestSchema.safeParse(ctx.body);
	if (
		!parsed.success ||
		parsed.data.resource !== configuration.centralAdminAudience ||
		ctx.headers?.has('authorization') ||
		ctx.headers?.get('cookie')
	)
		throw new APIError('BAD_REQUEST', { error: 'invalid_request' });
	const { client: calling } = await provider.authenticateClient({ requireCredentials: false });
	if (calling.clientId !== configuration.ownerFleetCliClientId || calling.disabled)
		throw new APIError('BAD_REQUEST', { error: 'invalid_client' });
	const dpopJkt = await verifyPersonCliTokenProof({
		context: ctx,
		issuer: configuration.issuer,
		platform,
	});
	const record = await readPersonCliDeviceCodeByDeviceCode(openDatabase, parsed.data.device_code);
	const now = platform.clock.now();
	const decision = decidePersonCliDevicePoll({ record, now });
	if (
		!record ||
		record.clientId !== calling.clientId ||
		record.resource !== parsed.data.resource ||
		record.scope !== PERSON_CLI_DEVICE_SCOPE
	)
		throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
	if (decision.kind === 'refuse') throw new APIError('BAD_REQUEST', { error: decision.error });
	if (decision.kind !== 'redeem') {
		await recordPersonCliDevicePoll({
			openDatabase,
			id: record.id,
			now,
			...(decision.kind === 'slow-down' ? { nextPollingIntervalMs: decision.nextIntervalMs } : {}),
		});
		throw new APIError('BAD_REQUEST', {
			error: decision.kind === 'slow-down' ? 'slow_down' : 'authorization_pending',
		});
	}
	if (!record.userId || !record.approverSessionId)
		throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
	// The approving session is read once, here: the login it creates no longer needs it.
	const snapshotAt = platform.clock.now();
	const authority = await props.store.authorizations.readPersonFleetSnapshot(
		record.userId,
		record.approverSessionId,
	);
	if (authority.kind === 'store-unavailable') throw refreshTemporarilyUnavailableError();
	const snapshot = authority.value;
	const { claims, loginExpiresAtMs } = issueSlidingPersonCliClaims({
		snapshot,
		snapshotAt,
		accessTokenSeconds: configuration.accessTokenSeconds,
	});
	// No organization override: switching the browser session invalidates this grant.
	if (snapshot === null || claims.organization_id !== record.organizationId)
		throw invalidGrantError();
	// Everything is prepared before the one write that takes the code.
	const loginId = platform.ids.nextId();
	const refreshToken = newPersonCliCredential(platform);
	const scopes = ['fleet:admin', 'offline_access'];
	const signed = await signPersonCliAccessToken({
		context: ctx,
		configuration,
		platform,
		personId: record.userId,
		loginId,
		dpopJkt,
		scopes,
		claims,
	});
	const outcome = await redeemDeviceCodeIntoPersonCliLogin({
		openDatabase,
		platform,
		deviceCodeId: record.id,
		login: {
			id: loginId,
			userId: record.userId,
			clientId: calling.clientId,
			organizationId: record.organizationId,
			dpopJkt,
			confirmation: snapshot.confirmation,
			approvingSessionId: record.approverSessionId,
			sourceDeviceCodeId: record.id,
			expiresAtMs: loginExpiresAtMs,
			createdAtMs: snapshotAt,
		},
		refreshToken: {
			id: platform.ids.nextId(),
			digest: await provider.hashToken(refreshToken, 'refresh_token'),
			resources: [configuration.centralAdminAudience],
			scopes,
			createdAtMs: signed.issuedAt * 1000,
		},
		nowMs: platform.clock.now(),
	});
	if (outcome === 'failed') throw refreshTemporarilyUnavailableError();
	if (outcome === 'refused') throw invalidGrantError();
	return { ...signed.body, refresh_token: refreshToken, id_token: undefined };
}
