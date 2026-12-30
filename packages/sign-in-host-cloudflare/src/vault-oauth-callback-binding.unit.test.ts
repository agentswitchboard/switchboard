import { uuid7Schema } from '@agent-collaboration/sign-in-core';
import type {
	SignInHttpHandlerOptions,
	VaultOAuthCallbackRequest,
} from '@agent-collaboration/sign-in-core/better-auth';
import { expect, it, vi } from 'vitest';

import worker from '#sign-in-host-cloudflare/index';

vi.mock('cloudflare:workers', () => ({
	WorkerEntrypoint: class {
		readonly env = undefined;
	},
	tracing: undefined,
}));
// The first-request login adoption needs a store; its own host tests cover it.
vi.mock(import('#sign-in-host-cloudflare/refresh-chains/worker-person-cli-login-backfill'), () => ({
	ensurePersonCliLoginsAdopted: async () => 'ready' as const,
}));
vi.mock('#sign-in-host-cloudflare/worker-configuration', () => ({
	signInWorkerConfiguration: () => ({ configuration: {} }),
}));

const payload = {
	code: 'fixture-code',
	state: 'opaque-state',
	sessionPersonId: uuid7Schema.parse('01900000-0000-7000-8000-000000000001'),
	redirectUri: 'https://auth.example.invalid/oauth/connectors/callback',
} satisfies VaultOAuthCallbackRequest;

// Observe only the adapter installed by default.fetch. The route owns session and query validation.
vi.mock(import('@agent-collaboration/sign-in-core/better-auth'), async (original) => ({
	...(await original()),
	createSignInHttpHandler:
		(_configuration: unknown, options?: SignInHttpHandlerOptions) =>
		async (): Promise<Response> => {
			const callback = options?.vaultOAuthCallback;
			if (!callback) return new Response(null, { status: 503 });
			return Response.json(await callback.completeCallback(payload));
		},
	signInUnavailableResponse: () => new Response(null, { status: 500 }),
}));

function unexpected(): never {
	throw new Error('Unexpected storage or Central call');
}
function callWorker(binding?: unknown): Promise<Response> {
	const limit = { limit: async () => ({ success: true }) };
	const bindings = {
		DB: {
			prepare: unexpected,
			batch: unexpected,
			exec: unexpected,
			dump: unexpected,
			withSession: unexpected,
		},
		CENTRAL: { fetch: unexpected, connect: unexpected },
		AUTH_REQUESTS: limit,
		SIGN_IN_DB_IDENTITY: '019f0000-0000-7000-8000-000000000001',
		SIGN_IN_KEY_WRAP_KEKS: JSON.stringify([
			{
				kek_id: '019f0000-0000-7000-8000-000000000002',
				generation: 1,
				role: 'write',
				key_b64url: 'A'.repeat(43),
			},
		]),
		SIGN_IN_ATTEMPTS: limit,
		PERSON_LINK_TOKENS: limit,
		SIGN_IN_CONFIGURATION: '{}',
		GOOGLE_CLIENT_ID: 'fixture',
		GITHUB_CLIENT_ID: 'fixture',
		GOOGLE_CLIENT_SECRET: 'fixture',
		GITHUB_CLIENT_SECRET: 'fixture',
		TURNSTILE_SECRET_KEY: 'fixture',
		AUTH_SECRET: 'fixture',
		...(binding === undefined ? {} : { VAULT_OAUTH: binding }),
	};
	return worker.fetch(new Request(payload.redirectUri), bindings, { waitUntil: unexpected });
}

it.each([undefined, null, 'invalid', {}, { completeCallback: 1 }])(
	'leaves the callback unavailable for binding %j',
	async (binding) => {
		const response = await callWorker(binding);
		expect(response.status).toBe(503);
	},
);
it('forwards to the optional RPC through default.fetch with the binding receiver intact', async () => {
	const result = { ok: true, outcome: 'promoted' };
	const completeCallback = vi.fn(function (
		this: unknown,
		request: VaultOAuthCallbackRequest,
	): Promise<unknown> {
		expect(this).toBe(binding);
		expect(request).toEqual(payload);
		return Promise.resolve(result);
	});
	const binding = { completeCallback };
	const response = await callWorker(binding);
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual(result);
	expect(completeCallback).toHaveBeenCalledOnce();
});
