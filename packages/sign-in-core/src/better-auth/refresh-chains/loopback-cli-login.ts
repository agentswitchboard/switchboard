import type { GenericEndpointContext } from '@better-auth/core';
import { getOAuthProviderApi } from '@better-auth/oauth-provider';
import { APIError } from 'better-auth/api';
import { decodeJwt } from 'jose';
import { z } from 'zod';

import {
	invalidGrantError,
	refreshTemporarilyUnavailableError,
	signReleasablePersonCliPayload,
	type PersonCliTokenResponse,
} from '#sign-in-core/better-auth/refresh-chains/person-cli-access-token';
import type { PersonCliRefreshProps } from '#sign-in-core/better-auth/refresh-chains/person-cli-refresh-rotation';
import { personFleetTokenClaimsSchema } from '#sign-in-core/contracts/person-fleet-token';
import { PERSON_CLI_LOGIN_SLIDING_TTL_SECONDS } from '#sign-in-core/machine-login/machine-token-policy';
import { bindLoopbackRefreshTokenToPersonCliLogin } from '#sign-in-core/refresh-chains/person-cli-login-creation';

const loopbackRouteSchema = z.object({ grant_type: z.string(), client_id: z.string() });
const issuedTokensSchema = z.object({
	access_token: z.string(),
	refresh_token: z.string(),
	expires_in: z.number(),
	expires_at: z.number(),
	token_type: z.literal('DPoP'),
	scope: z.string(),
});

/**
 * Gives a loopback sign-in its own login before its tokens leave: the refresh token the provider
 * just stored joins it, and the access token is signed again to name it instead of the browser
 * session. Undefined leaves the provider's answer as it is.
 */
export async function bindLoopbackCliLogin(
	context: GenericEndpointContext,
	props: PersonCliRefreshProps,
	returned: unknown,
): Promise<PersonCliTokenResponse | undefined> {
	const { configuration, platform, openDatabase } = props;
	const route = loopbackRouteSchema.safeParse(context.body);
	if (
		!route.success ||
		route.data.grant_type.trim() !== 'authorization_code' ||
		route.data.client_id !== configuration.ownerFleetCliClientId
	)
		return undefined;
	const issued = issuedTokensSchema.safeParse(returned);
	if (!issued.success) return undefined;
	try {
		const payload = decodeJwt(issued.data.access_token);
		const claims = personFleetTokenClaimsSchema.safeParse(payload);
		// Any other token is the release fence's to refuse.
		if (!claims.success) return undefined;
		const nowMs = platform.clock.now();
		const loginExpiresAtMs = nowMs + PERSON_CLI_LOGIN_SLIDING_TTL_SECONDS * 1000;
		const loginId = platform.ids.nextId();
		const accessToken = await signReleasablePersonCliPayload(
			{ context, configuration, platform },
			{ ...payload, sid: loginId, session_expires_at_ms: loginExpiresAtMs },
		);
		const provider = getOAuthProviderApi(context, props.providerOptions());
		const outcome = await bindLoopbackRefreshTokenToPersonCliLogin({
			openDatabase,
			platform,
			refreshTokenDigest: await provider.hashToken(issued.data.refresh_token, 'refresh_token'),
			login: {
				id: loginId,
				userId: claims.data.sub,
				clientId: configuration.ownerFleetCliClientId,
				organizationId: claims.data.organization_id,
				dpopJkt: claims.data.cnf.jkt,
				approvingSessionId: claims.data.sid,
				sourceDeviceCodeId: null,
				expiresAtMs: loginExpiresAtMs,
				createdAtMs: nowMs,
			},
			nowMs,
		});
		if (outcome === 'failed') throw refreshTemporarilyUnavailableError();
		if (outcome === 'refused') throw invalidGrantError();
		return { ...issued.data, access_token: accessToken };
	} catch (error) {
		if (error instanceof APIError && error.statusCode < 500) throw error;
		throw refreshTemporarilyUnavailableError();
	}
}
