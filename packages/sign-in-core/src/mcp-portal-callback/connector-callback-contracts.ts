import { z } from 'zod';

import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { connectorOAuthCallbackPath } from '#sign-in-core/mcp-portal-callback/connector-callback-path';
export { connectorOAuthCallbackPath };

export const callbackValue = z.string().max(4096).trim().min(1);
export const vaultOAuthCallbackRequestSchema = z.strictObject({
	code: callbackValue,
	state: callbackValue,
	sessionPersonId: uuid7Schema,
	redirectUri: z.url({ protocol: /^https?$/u }).refine((value) => {
		const url = URL.parse(value);
		return url !== null && value === url.origin + connectorOAuthCallbackPath;
	}),
});
export type VaultOAuthCallbackRequest = z.infer<typeof vaultOAuthCallbackRequestSchema>;

export const closedRefusal = z.enum([
	'person_mismatch',
	'expired',
	'forged',
	'org_mismatch',
	'ceremony_mismatch',
	'replayed_or_unknown',
	'invalid_callback',
	'invalid_identifier',
	'identity_unverified',
	'staleOrCancelledCeremony',
	'not_stageable',
	'not_pending',
	'accountNotFound',
	'invalid_grant',
	'oauth_error',
	'refused',
	'blocked_redirect',
	'not_found',
]);
const serviceFailure = z.enum([
	'central_unavailable',
	'transient_upstream_error',
	'unknown_key_generation',
	'vault_not_booted',
	'stale_writer',
	'writer_below_commit_floor',
	'verifier_unreadable',
	'secret_unreadable',
	'invalid_allowed_hosts',
	'staged_result_unreadable',
]);

const failure = z.discriminatedUnion('reason', [
	z.strictObject({
		ok: z.literal(false),
		reason: z.literal('central_sync_pending'),
		ceremonyId: uuid7Schema,
	}),
	z.strictObject({
		ok: z.literal(false),
		reason: z.literal('vault_boot_refused'),
		bootRefusal: z.string().min(1),
	}),
	z.strictObject({ ok: z.literal(false), reason: closedRefusal }),
	z.strictObject({ ok: z.literal(false), reason: serviceFailure }),
]);
export const vaultOAuthCallbackOutcomeSchema = z.discriminatedUnion('ok', [
	z.strictObject({
		ok: z.literal(true),
		outcome: z.enum(['promoted', 'already_promoted', 'superseded_no_op']),
	}),
	failure,
]);
export type VaultOAuthCallbackOutcome = z.infer<typeof vaultOAuthCallbackOutcomeSchema>;

export interface VaultOAuthCallbackClient {
	completeCallback(request: VaultOAuthCallbackRequest): Promise<unknown>;
}

/** Admission can reject a callback before it reaches the route. Keep its query private too. */
export function protectAdmissionRefusal(request: Request, response: Response): Response {
	if (new URL(request.url).pathname === connectorOAuthCallbackPath)
		response.headers.set('referrer-policy', 'no-referrer');
	return response;
}
