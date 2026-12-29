import { DEVICE_CODE_GRANT_TYPE } from '@better-auth/oauth-provider';
import { z } from 'zod';

import type { SignInHttpConfiguration } from '#sign-in-core/better-auth/sign-in-http-handler';
import { requireStoredValue } from '#sign-in-core/better-auth/store-result-adapters';
import {
	personCliDeviceCodeRequestSchema,
	personCliDeviceCodeResponseSchema,
	personCliDeviceTokenRequestSchema,
	PERSON_CLI_DEVICE_EXPIRES_IN_SECONDS,
	PERSON_CLI_DEVICE_POLL_INTERVAL_SECONDS,
} from '#sign-in-core/cli-device-login/person-cli-device-contracts';
import { sanitizeRequestUserAgent } from '#sign-in-core/cli-device-login/person-cli-device-rules';
import { trustedSignInClientAddressHeader } from '#sign-in-core/contracts/sign-in-client-address';
import { formatDeviceUserCode } from '#sign-in-core/machine-login/device-user-code';
import { privateResponseHeaders } from '#sign-in-core/response-release/private-response';
import { insertPersonCliDeviceCodeUnique } from '#sign-in-core/storage/person-cli-device-code-store';

const headers = { ...privateResponseHeaders, pragma: 'no-cache' };
export function deviceRequestError(error: 'invalid_request' | 'invalid_client'): Response {
	return Response.json({ error }, { status: 400, headers });
}

export function parseDeviceForm(props: {
	readonly request: Request;
	readonly body: URLSearchParams;
	readonly configuration: Pick<
		SignInHttpConfiguration['configuration'],
		'ownerFleetCliClientId' | 'centralAdminAudience'
	>;
	readonly phase: 'start' | 'poll';
}):
	| z.infer<typeof personCliDeviceCodeRequestSchema>
	| z.infer<typeof personCliDeviceTokenRequestSchema>
	| null {
	const { request, body, configuration, phase } = props;
	if (
		request.method !== 'POST' ||
		new URL(request.url).search !== '' ||
		request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
			'application/x-www-form-urlencoded' ||
		request.headers.has('authorization') ||
		request.headers.get('cookie') ||
		(phase === 'start' && request.headers.has('dpop')) ||
		new Set(body.keys()).size !== body.size
	)
		return null;
	const parsed = (
		phase === 'start' ? personCliDeviceCodeRequestSchema : personCliDeviceTokenRequestSchema
	).safeParse(Object.fromEntries(body));
	return parsed.success &&
		parsed.data.client_id === configuration.ownerFleetCliClientId &&
		parsed.data.resource === configuration.centralAdminAudience
		? parsed.data
		: null;
}

export async function handlePersonCliDeviceCodeStart(
	request: Request,
	props: SignInHttpConfiguration,
): Promise<Response | null> {
	const { configuration, platform, store, openDatabase } = props;
	const form = new URLSearchParams(await request.clone().text());
	if (
		configuration.machineLogin !== undefined &&
		!form.getAll('client_id').includes(configuration.ownerFleetCliClientId)
	)
		return null;
	const body = parseDeviceForm({ request, body: form, configuration, phase: 'start' });
	if (!body || !('organization_id' in body)) return deviceRequestError('invalid_request');
	const client = requireStoredValue(await store.bootstrap.readClient(body.client_id));
	if (!client || client.disabled || !client.grantTypes?.includes(DEVICE_CODE_GRANT_TYPE))
		return deviceRequestError('invalid_client');
	const pair = await insertPersonCliDeviceCodeUnique({
		openDatabase,
		platform,
		request: {
			clientId: body.client_id,
			resource: body.resource,
			organizationId: body.organization_id,
			requestIp: request.headers.get(trustedSignInClientAddressHeader),
			requestUserAgent: sanitizeRequestUserAgent(request.headers.get('user-agent')),
		},
	});
	return personCliDeviceStartResponse(pair, configuration.issuer);
}

export function personCliDeviceStartResponse(
	pair: { readonly deviceCode: string; readonly userCode: string },
	issuer: string,
): Response {
	return Response.json(
		personCliDeviceCodeResponseSchema.parse({
			device_code: pair.deviceCode,
			user_code: formatDeviceUserCode(pair.userCode),
			verification_uri: new URL('/device', issuer).href,
			expires_in: PERSON_CLI_DEVICE_EXPIRES_IN_SECONDS,
			interval: PERSON_CLI_DEVICE_POLL_INTERVAL_SECONDS,
		}),
		{ headers },
	);
}

const devicePollErrorSchema = z.object({
	error: z.enum([
		'authorization_pending',
		'slow_down',
		'access_denied',
		'expired_token',
		'invalid_dpop_proof',
		'invalid_grant',
		'invalid_client',
		'invalid_request',
	]),
});
export async function projectDevicePollError(response: Response): Promise<Response> {
	const body = devicePollErrorSchema.safeParse(await response.json().catch(() => null));
	return Response.json(body.success ? body.data : { error: 'invalid_request' }, {
		status: 400,
		headers,
	});
}
