import { MACHINE_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS } from '#sign-in-core/machine-login/machine-token-policy';
import { privateResponseHeaders } from '#sign-in-core/response-release/private-response';

/** The status each refusal answers. The machine reads the reason; it never carries central's. */
const refusalStatuses = {
	'invalid-request': 400,
	'credential-ambiguous': 401,
	'machine-token-invalid': 401,
	'browser-context-refused': 403,
	'enrollment-refused': 403,
	'organization-refused': 403,
	'upgrade-refused': 403,
	'method-not-allowed': 405,
	'request-too-large': 413,
	'content-type-refused': 415,
	'rate-limited': 429,
	'authorization-unavailable': 503,
	'sign-in-unavailable': 503,
	'signing-unavailable': 503,
} as const;

export type McpSessionMintRefusal =
	| {
			readonly kind: 'refuse';
			readonly reason: Exclude<keyof typeof refusalStatuses, 'rate-limited'>;
	  }
	| {
			readonly kind: 'refuse';
			readonly reason: 'rate-limited';
			readonly retryAfterSeconds: number;
	  };

/** Every refusal is private to its caller, and every one worth retrying says when. */
export function mcpSessionMintRefusalResponse(refusal: McpSessionMintRefusal): Response {
	const status = refusalStatuses[refusal.reason];
	const headers = new Headers(privateResponseHeaders);
	if (status === 405) headers.set('allow', 'POST');
	if (refusal.reason === 'rate-limited')
		headers.set('retry-after', String(refusal.retryAfterSeconds));
	if (status === 503)
		headers.set('retry-after', String(MACHINE_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS));
	return Response.json({ error: refusal.reason }, { status, headers });
}
