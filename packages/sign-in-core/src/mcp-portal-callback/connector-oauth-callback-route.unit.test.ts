import { describe, expect, it, vi, type Mock } from 'vitest';

import {
	noopSignInTracer,
	scrubSignInSpanRoute,
	type SignInTracer,
} from '#sign-in-core/contracts/sign-in-tracing';
import {
	connectorOAuthCallbackPath,
	respondToConnectorOAuthCallback,
	vaultOAuthCallbackRequestSchema,
	vaultOAuthCallbackOutcomeSchema,
	type VaultOAuthCallbackClient,
} from '#sign-in-core/mcp-portal-callback/connector-oauth-callback-route';
import {
	classifySignInRequest,
	signInRequestPolicies,
} from '#sign-in-core/request-limits/request-limit-policy';
import { isPublicSignInRoute } from '#sign-in-core/response-release/sign-in-request-handler';

const issuer = 'https://auth.example.invalid';
const userId = '01900000-0000-7000-8000-000000000001';
const query = 'code=private-code&state=opaque-state';
const promoted = { ok: true, outcome: 'promoted' };
const expectedRequest = {
	code: 'private-code',
	state: 'opaque-state',
	sessionPersonId: userId,
	redirectUri: issuer + '/oauth/connectors/callback',
};
interface Options {
	readonly appOrigin?: string;
	readonly method?: string;
	readonly search?: string;
	readonly account?: { userId: string } | null;
	readonly reply?: unknown;
	readonly unbound?: boolean;
	readonly tracer?: SignInTracer;
}
async function respond(options: Options = {}): Promise<{
	response: Response;
	readAccount: Mock<() => Promise<{ userId: string } | null>>;
	completeCallback: Mock<VaultOAuthCallbackClient['completeCallback']>;
}> {
	const readAccount = vi.fn(async () =>
		options.account === undefined ? { userId } : options.account,
	);
	const completeCallback = vi.fn<VaultOAuthCallbackClient['completeCallback']>(async () => {
		if (options.reply instanceof Error) throw options.reply;
		return 'reply' in options ? options.reply : promoted;
	});
	const response = await respondToConnectorOAuthCallback({
		request: new Request(
			'https://spoof.invalid/oauth/connectors/callback?' + (options.search ?? query),
			{
				method: options.method ?? 'GET',
				headers: { host: 'attacker.invalid', cookie: 'private-cookie' },
			},
		),
		issuer,
		...(options.appOrigin === undefined ? {} : { appOrigin: options.appOrigin }),
		readAccount,
		landingPathOf: () => '/approvals',
		vaultOAuthCallback: options.unbound ? undefined : { completeCallback },
		tracer: options.tracer ?? noopSignInTracer,
	});
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('x-content-type-options')).toBe('nosniff');
	expect(response.headers.get('referrer-policy')).toBe('no-referrer');
	expect(response.headers.has('set-cookie')).toBe(false);
	if (response.status !== 303) expect(response.headers.has('location')).toBe(false);
	return { response, readAccount, completeCallback };
}
async function expectRedirect(response: Response, path: string): Promise<void> {
	expect(response.status).toBe(303);
	expect(response.headers.get('location')).toBe(issuer + path);
	expect(await response.text()).toBe('');
}
async function expectUnavailable(response: Response): Promise<void> {
	expect(response.status).toBe(503);
	expect(await response.json()).toEqual({ error: 'connector-callback-unavailable' });
}

describe('Sign-in connector OAuth callback', () => {
	it.each([promoted, { ok: false, reason: 'central_sync_pending', ceremonyId: userId }])(
		'lands connector UI on configured app while retaining errors on auth: %j',
		async (reply) => {
			const appOrigin = 'https://app.example.invalid';
			const { response } = await respond({ appOrigin, reply });
			expect(response.status).toBe(303);
			expect(response.headers.get('location')).toBe(
				appOrigin + '/approvals?connector=' + (reply.ok ? 'connected' : 'pending'),
			);
			const failure = await respond({ appOrigin, search: 'error=access_denied' });
			expect(failure.response.headers.get('location')).toBe(
				issuer + '/api/auth/error?error=access_denied',
			);
		},
	);
	it('uses callback-passkey admission, a GET-only public route and a scrubbed trace', () => {
		expect(connectorOAuthCallbackPath).toBe('/oauth/connectors/callback');
		const bucket = classifySignInRequest(connectorOAuthCallbackPath);
		expect(bucket).toBe('callback-passkey');
		expect(signInRequestPolicies[bucket]).toMatchObject({
			binding: 'SIGN_IN_ATTEMPTS',
			outer: { max: 10, windowSeconds: 60 },
		});
		expect(isPublicSignInRoute(connectorOAuthCallbackPath, 'GET')).toBe(true);
		expect(isPublicSignInRoute(connectorOAuthCallbackPath, 'POST')).toBe(false);
		expect(isPublicSignInRoute(connectorOAuthCallbackPath + '/other', 'GET')).toBe(false);
		expect(scrubSignInSpanRoute(connectorOAuthCallbackPath + '?' + query)).toBe(
			connectorOAuthCallbackPath,
		);
	});
	it('refuses POST without reading the session or reaching Vault', async () => {
		const { response, readAccount, completeCallback } = await respond({ method: 'POST' });
		expect(response.status).toBe(405);
		expect(response.headers.get('allow')).toBe('GET');
		expect(await response.json()).toEqual({ error: 'method-not-allowed' });
		expect(readAccount).not.toHaveBeenCalled();
		expect(completeCallback).not.toHaveBeenCalled();
	});
	it('redirects signed-out callers before Vault or provider errors', async () => {
		const { response, readAccount, completeCallback } = await respond({ account: null });
		await expectRedirect(response, '/sign-in');
		expect(readAccount).toHaveBeenCalledOnce();
		expect(completeCallback).not.toHaveBeenCalled();
		await expectRedirect(
			(await respond({ account: null, search: 'error=denied' })).response,
			'/sign-in',
		);
	});
	it.each([
		['error=access_denied&error_description=private', 'access_denied'],
		['error=', 'oauth_provider_error'],
		['error=%3Cscript%3E&' + query, 'oauth_provider_error'],
	])('sanitizes provider errors %s', async (search, slug) => {
		const { response, completeCallback } = await respond({ search });
		await expectRedirect(response, '/api/auth/error?error=' + slug);
		expect(completeCallback).not.toHaveBeenCalled();
	});
	it.each([
		['missing code', 'state=x'],
		['missing state', 'code=x'],
		['blank code', 'code=%20&state=x'],
		['blank state', 'code=x&state=%20'],
		['duplicate code', query + '&code=second'],
		['duplicate state', query + '&state=second'],
		['long code', 'code=' + 'x'.repeat(4097) + '&state=x'],
		['long state', 'code=x&state=' + 'x'.repeat(4097)],
	])('refuses %s before Vault', async (_label, search) => {
		const { response, completeCallback } = await respond({ search });
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: 'invalid-callback' });
		expect(completeCallback).not.toHaveBeenCalled();
	});
	it('accepts the exact length boundary, trims and forwards no other parameters', async () => {
		const value = 'x'.repeat(4096);
		const { completeCallback } = await respond({
			search: 'code=' + value + '&state=%20opaque-state%20&sessionPersonId=wrong',
		});
		expect(completeCallback).toHaveBeenCalledWith({ ...expectedRequest, code: value });
	});
	it.each([{ unbound: true }, { account: { userId: 'invalid' } }])(
		'refuses unavailable prerequisites %j',
		async (options) => {
			const { response, completeCallback } = await respond(options);
			await expectUnavailable(response);
			expect(completeCallback).not.toHaveBeenCalled();
		},
	);
	it('uses only the configured issuer and traces one callback even if tracing fails', async () => {
		const spans: unknown[] = [];
		const tracer: SignInTracer = {
			async withSpan(name, attributes, run) {
				spans.push({ name, attributes });
				await run();
				throw new Error('trace failure');
			},
		};
		const { response, completeCallback } = await respond({ tracer });
		expect(completeCallback.mock.calls).toEqual([[expectedRequest]]);
		expect(spans).toEqual([
			{
				name: 'sign-in.connector-oauth-callback',
				attributes: { 'url.route': connectorOAuthCallbackPath },
			},
		]);
		await expectRedirect(response, '/approvals?connector=connected');
	});
	it.each([
		'https://user@auth.example.invalid',
		'https://user@auth.example.invalid' + connectorOAuthCallbackPath,
		'https://user:pass@auth.example.invalid' + connectorOAuthCallbackPath,
		'file://host',
		'not a url',
		issuer + '/wrong',
		issuer + connectorOAuthCallbackPath + '#secret',
		issuer + connectorOAuthCallbackPath + '?state=untrusted',
	])('rejects invalid redirect URI %s', (redirectUri) => {
		expect(
			vaultOAuthCallbackRequestSchema.safeParse({ ...expectedRequest, redirectUri }).success,
		).toBe(false);
	});
	it.each([
		[{ ok: true, outcome: 'already_promoted' }, '/approvals?connector=connected'],
		[{ ok: true, outcome: 'superseded_no_op' }, '/api/auth/error?error=connector_superseded'],
		[
			{ ok: false, reason: 'central_sync_pending', ceremonyId: userId },
			'/approvals?connector=pending',
		],
	] as const)('projects only the browser outcome from %j', async (reply, path) => {
		await expectRedirect((await respond({ reply })).response, path);
	});
	it.each([
		['person_mismatch', 'person_mismatch'],
		['expired', 'state_expired'],
		['forged', 'state_invalid'],
		['org_mismatch', 'state_invalid'],
		['ceremony_mismatch', 'state_invalid'],
		['replayed_or_unknown', 'state_replayed'],
		['invalid_callback', 'callback_invalid'],
		['invalid_identifier', 'callback_invalid'],
		['identity_unverified', 'identity_unverified'],
		['staleOrCancelledCeremony', 'ceremony_cancelled'],
		['not_stageable', 'ceremony_cancelled'],
		['not_pending', 'ceremony_cancelled'],
		['accountNotFound', 'account_not_found'],
		['invalid_grant', 'oauth_rejected'],
		['oauth_error', 'oauth_rejected'],
		['refused', 'oauth_rejected'],
		['blocked_redirect', 'oauth_rejected'],
		['not_found', 'client_not_found'],
	])('maps %s to its closed slug', async (reason, slug) => {
		await expectRedirect(
			(await respond({ reply: { ok: false, reason } })).response,
			'/api/auth/error?error=connector_' + slug,
		);
	});
	it('recognizes an invalid host list as a typed service failure', () => {
		const refusal = { ok: false, reason: 'invalid_allowed_hosts' };
		expect(vaultOAuthCallbackOutcomeSchema.parse(refusal)).toEqual(refusal);
	});
	it.each([
		null,
		undefined,
		'unexpected',
		new Error('private RPC failure'),
		{ ok: true },
		{ ok: true, outcome: 'other' },
		{ ...promoted, accountId: userId },
		{ ok: false, reason: 'forged', secret: 'raw' },
		{ ok: false, reason: 'central_sync_pending' },
		{ ok: false, reason: 'central_sync_pending', ceremonyId: 'wrong' },
		{ ok: false, reason: 'central_sync_pending', ceremonyId: userId, extra: 1 },
		{ ok: false, reason: 'vault_boot_refused', bootRefusal: 'stale_writer' },
		...[
			'central_unavailable',
			'transient_upstream_error',
			'unknown_key_generation',
			'stale_writer',
			'vault_not_booted',
			'writer_below_commit_floor',
			'verifier_unreadable',
			'secret_unreadable',
			'invalid_allowed_hosts',
			'staged_result_unreadable',
			'unknown',
		].map((reason) => ({ ok: false, reason })),
	])('fails closed for unavailable or malformed reply %j', async (reply) => {
		await expectUnavailable((await respond({ reply })).response);
	});
});
