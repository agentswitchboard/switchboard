import { DEVICE_CODE_GRANT_TYPE } from '@better-auth/oauth-provider';

import { basicClientId } from '#sign-in-core/better-auth/provider-response-release';
import { temporarilyUnavailableMachineTokenResponse } from '#sign-in-core/response-release/machine-device-response';
import {
	signInUnavailableResponse,
	tokenTemporarilyUnavailableResponse,
} from '#sign-in-core/response-release/private-response';

/** The clients whose token requests get an OAuth answer; both are unknown until configured. */
export interface StartupTokenClients {
	readonly ownerFleetCliClientId?: string | undefined;
	readonly machineRouterClientId?: string | undefined;
}

/**
 * A host's answer when it cannot reach the sign-in handler. A command line or a machine asking for
 * a token gets the OAuth answer it retries on, so it keeps its credential; anyone else gets
 * sign-in's own 503. It reads a copy of the body, and never throws.
 */
export async function signInStartupUnavailableResponse(
	props: StartupTokenClients & { readonly request: Request },
): Promise<Response> {
	const { ownerFleetCliClientId, machineRouterClientId } = props;
	const asked = await readTokenRequest(props.request);
	if (asked === null) return signInUnavailableResponse();
	const { grant, clientId } = asked;
	const refresh = grant === 'refresh_token';
	if (!refresh && grant !== DEVICE_CODE_GRANT_TYPE) return signInUnavailableResponse();
	if (ownerFleetCliClientId === undefined)
		return refresh ? tokenTemporarilyUnavailableResponse() : signInUnavailableResponse();
	if (clientId === ownerFleetCliClientId) return tokenTemporarilyUnavailableResponse();
	// Any other refreshing client may be a machine: its enrollment cannot be looked up yet.
	return machineRouterClientId !== undefined && (refresh || clientId === machineRouterClientId)
		? temporarilyUnavailableMachineTokenResponse()
		: signInUnavailableResponse();
}

/** The grant and client a token request names, read as the handler reads them. */
async function readTokenRequest(
	request: Request,
): Promise<{ readonly grant: string; readonly clientId: string } | null> {
	try {
		if (
			request.method !== 'POST' ||
			new URL(request.url).pathname !== '/api/auth/oauth2/token' ||
			request.bodyUsed
		)
			return null;
		const body = new URLSearchParams(await request.clone().text());
		const grant = body.get('grant_type')?.trim();
		const clientId = body.get('client_id') ?? basicClientId(request.headers.get('authorization'));
		return grant && clientId ? { grant, clientId } : null;
	} catch {
		return null;
	}
}
