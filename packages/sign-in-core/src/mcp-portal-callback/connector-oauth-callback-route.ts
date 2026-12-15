import type { z } from 'zod';

import {
	runSignInTracedOperation,
	type SignInTracer,
} from '#sign-in-core/contracts/sign-in-tracing';
import {
	callbackValue,
	closedRefusal,
	vaultOAuthCallbackRequestSchema,
	vaultOAuthCallbackOutcomeSchema,
	type VaultOAuthCallbackClient,
} from '#sign-in-core/mcp-portal-callback/connector-callback-contracts';
import { connectorOAuthCallbackPath } from '#sign-in-core/mcp-portal-callback/connector-callback-path';
import { displayableErrorCode } from '#sign-in-core/pages/auth-error-page';
import { privateResponseHeaders } from '#sign-in-core/response-release/private-response';

export {
	connectorOAuthCallbackPath,
	vaultOAuthCallbackRequestSchema,
	vaultOAuthCallbackOutcomeSchema,
	type VaultOAuthCallbackClient,
	type VaultOAuthCallbackRequest,
	type VaultOAuthCallbackOutcome,
} from '#sign-in-core/mcp-portal-callback/connector-callback-contracts';

const refusalSlugs = {
	person_mismatch: 'connector_person_mismatch',
	expired: 'connector_state_expired',
	forged: 'connector_state_invalid',
	org_mismatch: 'connector_state_invalid',
	ceremony_mismatch: 'connector_state_invalid',
	replayed_or_unknown: 'connector_state_replayed',
	invalid_callback: 'connector_callback_invalid',
	invalid_identifier: 'connector_callback_invalid',
	identity_unverified: 'connector_identity_unverified',
	staleOrCancelledCeremony: 'connector_ceremony_cancelled',
	not_stageable: 'connector_ceremony_cancelled',
	not_pending: 'connector_ceremony_cancelled',
	accountNotFound: 'connector_account_not_found',
	invalid_grant: 'connector_oauth_rejected',
	oauth_error: 'connector_oauth_rejected',
	refused: 'connector_oauth_rejected',
	blocked_redirect: 'connector_oauth_rejected',
	not_found: 'connector_client_not_found',
} satisfies Record<z.infer<typeof closedRefusal>, string>;

interface CallbackProps<Account extends { readonly userId: string }> {
	readonly request: Request;
	readonly issuer: string;
	readonly appOrigin?: string;
	readonly readAccount: () => Promise<Account | null>;
	readonly landingPathOf: (account: Account) => '/approvals' | '/owner-ready';
	readonly vaultOAuthCallback?: VaultOAuthCallbackClient | undefined;
	readonly tracer: SignInTracer;
}

const headers = { ...privateResponseHeaders, 'referrer-policy': 'no-referrer' };

function unavailable(): Response {
	return Response.json({ error: 'connector-callback-unavailable' }, { status: 503, headers });
}

/** The session supplies the person. Only Vault can authenticate and consume the opaque state. */
export async function respondToConnectorOAuthCallback<Account extends { readonly userId: string }>(
	props: CallbackProps<Account>,
): Promise<Response> {
	const { request, issuer, readAccount, landingPathOf, vaultOAuthCallback, tracer } = props;
	if (request.method !== 'GET')
		return Response.json(
			{ error: 'method-not-allowed' },
			{ status: 405, headers: { ...headers, allow: 'GET' } },
		);
	const redirect = (path: string): Response =>
		new Response(null, {
			status: 303,
			headers: {
				...headers,
				location: new URL(
					path,
					path.startsWith('/approvals?connector=') ? (props.appOrigin ?? issuer) : issuer,
				).href,
			},
		});
	const errorPage = (slug: string): Response => redirect('/api/auth/error?error=' + slug);
	try {
		const account = await readAccount();
		if (account === null) return redirect('/sign-in');
		const { searchParams } = new URL(request.url);
		if (searchParams.has('error'))
			return errorPage(displayableErrorCode(searchParams.get('error')) ?? 'oauth_provider_error');
		const codes = searchParams.getAll('code');
		const states = searchParams.getAll('state');
		if (
			codes.length !== 1 ||
			states.length !== 1 ||
			!callbackValue.safeParse(codes[0]).success ||
			!callbackValue.safeParse(states[0]).success
		) {
			return Response.json({ error: 'invalid-callback' }, { status: 400, headers });
		}
		if (!vaultOAuthCallback) return unavailable();
		const input = vaultOAuthCallbackRequestSchema.safeParse({
			code: codes[0],
			state: states[0],
			sessionPersonId: account.userId,
			redirectUri: new URL(connectorOAuthCallbackPath, issuer).href,
		});
		if (!input.success) return unavailable();
		const reply = await runSignInTracedOperation(
			() => vaultOAuthCallback.completeCallback(input.data),
			(run) =>
				tracer.withSpan(
					'sign-in.connector-oauth-callback',
					{ 'url.route': connectorOAuthCallbackPath },
					run,
				),
		);
		const parsed = vaultOAuthCallbackOutcomeSchema.safeParse(reply);
		if (!parsed.success) return unavailable();
		const result = parsed.data;
		if (result.ok) {
			if (result.outcome === 'superseded_no_op') return errorPage('connector_superseded');
			return redirect(landingPathOf(account) + '?connector=connected');
		}
		if (result.reason === 'central_sync_pending')
			return redirect(landingPathOf(account) + '?connector=pending');
		const refusal = closedRefusal.safeParse(result.reason);
		return refusal.success ? errorPage(refusalSlugs[refusal.data]) : unavailable();
	} catch {
		return unavailable();
	}
}
