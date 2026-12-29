import type { BetterAuthPlugin } from '@better-auth/core';
import { createDpopReplayStore, isDpopProofError, verifyDpopProof } from '@better-auth/core/oauth2';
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
import { personFleetAccessTokenClaims } from '#sign-in-core/better-auth/person-fleet-token-claims';
import { replayStoreCoveringLastAcceptedSecond } from '#sign-in-core/better-auth/person-link-mint-edge';
import type { SignInProviderProps } from '#sign-in-core/better-auth/provider-configuration';
import {
	PERSON_CLI_DEVICE_SCOPE,
	personCliDeviceTokenRequestSchema,
} from '#sign-in-core/cli-device-login/person-cli-device-contracts';
import { decidePersonCliDevicePoll } from '#sign-in-core/cli-device-login/person-cli-device-rules';
import {
	readPersonCliDeviceCodeByDeviceCode,
	recordPersonCliDevicePoll,
	redeemPersonCliDeviceCodeAtomically,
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
	const proofJwt = ctx.headers?.get('dpop')?.trim();
	if (!proofJwt || proofJwt.includes(','))
		throw new APIError('BAD_REQUEST', { error: 'invalid_dpop_proof' });
	const verified = await verifyDpopProof({
		proofJwt,
		method: 'POST',
		url: new URL('/api/auth/oauth2/token', configuration.issuer).href,
		nowSeconds: Math.floor(platform.clock.now() / 1000),
		signingAlgorithms: ['ES256'],
		replayStore: replayStoreCoveringLastAcceptedSecond(
			createDpopReplayStore(ctx.context.internalAdapter),
		),
	}).catch((error: unknown) => {
		if (isDpopProofError(error)) throw new APIError('BAD_REQUEST', { error: 'invalid_dpop_proof' });
		throw error;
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
	// The same coherent session read and issuance policy used by the claims contributor.
	// No organization override: switching the browser session invalidates this grant.
	const claims = await personFleetAccessTokenClaims({
		personId: record.userId,
		sessionId: record.approverSessionId,
		store: props.store,
		clock: platform.clock,
		accessTokenSeconds: configuration.accessTokenSeconds,
	});
	if (claims.organization_id !== record.organizationId)
		throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
	const user = await ctx.context.internalAdapter.findUserById(record.userId);
	if (!user?.emailVerified) throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
	const redeemed = await redeemPersonCliDeviceCodeAtomically({
		openDatabase,
		id: record.id,
		clientId: calling.clientId,
		now: platform.clock.now(),
	});
	if (!redeemed) throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
	props.requestState.cliDeviceOrganizationId = record.organizationId;
	return provider.issueTokens({
		client: calling,
		user,
		sessionId: record.approverSessionId,
		scopes: ['fleet:admin', 'offline_access'],
		resources: [configuration.centralAdminAudience],
		originalResources: [configuration.centralAdminAudience],
		confirmation: { jkt: verified.jkt },
	});
}
