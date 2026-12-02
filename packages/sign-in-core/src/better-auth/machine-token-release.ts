import { decodeJwt, decodeProtectedHeader } from 'jose';
import type { z } from 'zod';

import type { ProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import {
	machineTokenClaimsSchema,
	machineTokenResponseSchema,
	type MachineLoginConfiguration,
} from '#sign-in-core/machine-login/machine-login-contracts';
import {
	isMachineDecisionCurrent,
	isMachineTokenCurrent,
} from '#sign-in-core/machine-login/machine-token-policy';
import {
	machineResponseHeaders,
	projectMachineDeviceResponse,
	temporarilyUnavailableMachineTokenResponse,
} from '#sign-in-core/response-release/machine-device-response';

interface MachineTokenReleaseContext {
	readonly issuer: string;
	readonly configuration: MachineLoginConfiguration;
	readonly state: ProviderRequestState['machineToken'];
	readonly now: () => number;
}

export function validateMachineTokenReleaseCandidate(
	props: MachineTokenReleaseContext & { readonly body: unknown },
): z.infer<typeof machineTokenResponseSchema> {
	if (props.state.kind !== 'granted') throw new Error('Machine decision missing');
	const body = machineTokenResponseSchema.parse(props.body);
	if (decodeProtectedHeader(body.access_token).typ !== 'at+jwt')
		throw new Error('Wrong machine token type');
	const claims = machineTokenClaimsSchema.parse(decodeJwt(body.access_token));
	const now = Math.floor(props.now() / 1000);
	if (
		claims.iss !== props.issuer ||
		claims.aud !== props.configuration.machineAudience ||
		!isMachineTokenCurrent(claims, now) ||
		!isMachineDecisionCurrent(props.state, now) ||
		claims.grant_expires_at !== props.state.grantExpiresAt ||
		claims.principal.machine_id !== props.state.machineId ||
		claims.principal.enrollment_id !== props.state.enrollmentId ||
		claims.organization_id !== props.state.organizationId ||
		claims.client_id !== props.state.clientId ||
		claims.azp !== props.state.clientId ||
		body.machine_client_id !== props.state.clientId ||
		(Object.hasOwn(claims, 'sid') && claims['sid'] !== null) ||
		Object.hasOwn(claims, 'workspace_id')
	)
		throw new Error('Machine response does not match decision');
	return body;
}

/** Signing may await work after central decided. Recheck its fixed 60-second
 * redemption window at the response boundary; a delayed mint extends nothing. */
export async function releaseMachineTokenResponse(
	props: MachineTokenReleaseContext & { readonly response: Response },
): Promise<Response> {
	if (!props.response.ok)
		return projectMachineDeviceResponse('/api/auth/oauth2/token', props.response);
	try {
		const body = validateMachineTokenReleaseCandidate({
			...props,
			body: await props.response.clone().json(),
		});
		const headers = machineResponseHeaders(props.response);
		return Response.json(body, { status: props.response.status, headers });
	} catch {
		return temporarilyUnavailableMachineTokenResponse();
	}
}
