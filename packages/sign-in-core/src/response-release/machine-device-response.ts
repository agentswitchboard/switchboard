import { z } from 'zod';

import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import {
	deviceLoginRefusalSchema,
	machineDeviceApprovalResultSchema,
	machineLabelSchema,
	machineTokenRefusalSchema,
} from '#sign-in-core/machine-login/machine-login-contracts';
import { MACHINE_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS } from '#sign-in-core/machine-login/machine-token-policy';

const machineTokenPath = '/api/auth/oauth2/token';

export const machineDeviceCodeResponseSchema = z.object({
	device_code: z.string().min(1),
	user_code: z.string().min(1),
	verification_uri: z.url(),
	verification_uri_complete: z.url(),
	expires_in: z.number().int().positive(),
	interval: z.number().int().positive(),
});
const verifyDeviceResponse = z.object({
	user_code: z.string().min(1),
	status: z.enum(['pending', 'approved', 'denied']),
	machine_label: machineLabelSchema.optional(),
	organization_id: uuid7Schema.optional(),
	client_id: uuid7Schema.optional(),
	scope: z.literal('offline_access').optional(),
});
const knownDeviceError = z.enum([
	'invalid_request',
	'invalid_client',
	'invalid_grant',
	'invalid_target',
	'unsupported_grant_type',
	'expired_token',
	'unauthorized',
	'access_denied',
	'already_decided',
	'already_deciding',
	'device_not_verified',
	'authorization_pending',
	'slow_down',
	'machine_revocation_forbidden',
	'temporarily_unavailable',
]);
export const machineDeviceErrorResponseSchema = z.object({
	error: knownDeviceError,
	reason: deviceLoginRefusalSchema.optional(),
});
type MachineDeviceErrorResponse = z.infer<typeof machineDeviceErrorResponseSchema>;
/**
 * What the native token endpoint may say when it refuses a machine poll or refresh: a known error
 * and, for a refused refresh, central's machine-token reason.
 */
const machineTokenErrorReplySchema = z.object({
	error: knownDeviceError,
	reason: machineTokenRefusalSchema.optional(),
});

export async function projectMachineDeviceResponse(
	pathname: string,
	response: Response,
): Promise<Response> {
	if (pathname === machineTokenPath && response.status >= 500)
		return temporarilyUnavailableMachineTokenResponse(response);
	const headers = machineResponseHeaders(response);
	if (!response.ok)
		return Response.json(await releasedMachineError(pathname, response), {
			status: response.status,
			headers,
		});
	if (pathname === '/api/auth/oauth2/revoke') return new Response(null, { status: 200, headers });
	const schema = machineResponseSchema(pathname);
	if (schema === null) return response;
	const parsed = schema.safeParse(await response.json().catch(() => null));
	return parsed.success
		? Response.json(parsed.data, { status: response.status, headers })
		: Response.json({ error: 'temporarily_unavailable' }, { status: 503, headers });
}

/**
 * A refusal as released. The token endpoint's documented answer is the flat OAuth error alone
 * (`refresh-invalid_grant` in the machine device fixtures): the machine's decoder reads `error`
 * and admits no reason object, so central's reason is checked here and stays behind. Anything the
 * schemas do not admit is released as the generic error for its status.
 */
async function releasedMachineError(
	pathname: string,
	response: Response,
): Promise<MachineDeviceErrorResponse> {
	const reply: unknown = await response.json().catch(() => null);
	const fallback: MachineDeviceErrorResponse = {
		error: response.status >= 500 ? 'temporarily_unavailable' : 'invalid_request',
	};
	if (pathname === machineTokenPath) {
		const parsed = machineTokenErrorReplySchema.safeParse(reply);
		return parsed.success ? { error: parsed.data.error } : fallback;
	}
	const parsed = machineDeviceErrorResponseSchema.safeParse(reply);
	return parsed.success ? parsed.data : fallback;
}

export function temporarilyUnavailableMachineTokenResponse(response?: Response): Response {
	const headers = machineResponseHeaders(response);
	if (!headers.has('retry-after'))
		headers.set('retry-after', String(MACHINE_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS));
	return Response.json({ error: 'temporarily_unavailable' }, { status: 503, headers });
}

/** Only protocol cache and retry headers cross from the native handler. */
export function machineResponseHeaders(response?: Response): Headers {
	const headers = new Headers({ 'cache-control': 'no-store', pragma: 'no-cache' });
	const retry = response?.headers.get('retry-after');
	if (retry !== undefined && retry !== null && /^\d+$/u.test(retry))
		headers.set('retry-after', retry);
	return headers;
}

function machineResponseSchema(pathname: string): z.ZodType | null {
	switch (pathname) {
		case '/api/auth/device/code':
			return machineDeviceCodeResponseSchema;
		case '/api/auth/device':
			return verifyDeviceResponse;
		case '/api/auth/machine-login/approve':
			return machineDeviceApprovalResultSchema.strip();
		case '/api/auth/machine-login/deny':
			return z.object({ success: z.literal(true) });
		default:
			return null;
	}
}
