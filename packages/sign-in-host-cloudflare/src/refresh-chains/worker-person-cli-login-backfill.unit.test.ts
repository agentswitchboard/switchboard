import { runPersonCliLoginBackfill } from '@agent-collaboration/sign-in-core';
import { expect, it, vi } from 'vitest';

import worker from '#sign-in-host-cloudflare/index';

const events: string[] = [];

vi.mock('cloudflare:workers', () => ({
	WorkerEntrypoint: class {
		readonly env = undefined;
	},
	tracing: undefined,
}));
vi.mock('#sign-in-host-cloudflare/worker-configuration', () => ({
	signInWorkerConfiguration: () => ({}),
}));
vi.mock(import('@agent-collaboration/sign-in-core'), async (original) => ({
	...(await original()),
	runPersonCliLoginBackfill: vi.fn(),
}));
vi.mock(import('@agent-collaboration/sign-in-core/better-auth'), async (original) => ({
	...(await original()),
	createSignInHttpHandler: () => async (): Promise<Response> => {
		events.push('served');
		return new Response(null, { status: 204 });
	},
}));

function unexpected(): never {
	throw new Error('Unexpected storage or Central call');
}
const limit = { limit: async () => ({ success: true }) };
const bindings: AuthWorkerEnv = {
	DB: {
		prepare: unexpected,
		batch: unexpected,
		exec: unexpected,
		dump: unexpected,
		withSession: unexpected,
	},
	CENTRAL: { fetch: unexpected, connect: unexpected },
	AUTH_REQUESTS: limit,
	SIGN_IN_ATTEMPTS: limit,
	PERSON_LINK_TOKENS: limit,
	SIGN_IN_DB_IDENTITY: '019f0000-0000-7000-8000-000000000001',
	SIGN_IN_KEY_WRAP_KEKS: '[]',
	SIGN_IN_CONFIGURATION: '{}',
	GOOGLE_CLIENT_ID: 'fixture',
	GITHUB_CLIENT_ID: 'fixture',
	GOOGLE_CLIENT_SECRET: 'fixture',
	GITHUB_CLIENT_SECRET: 'fixture',
	TURNSTILE_SECRET_KEY: 'fixture',
	AUTH_SECRET: 'fixture',
};

it('adopts older CLI logins before an isolate serves, until one run succeeds', async () => {
	vi.mocked(runPersonCliLoginBackfill)
		.mockImplementationOnce(async () => {
			events.push('adoption failed');
			return { kind: 'store-unavailable', reason: 'database-error' };
		})
		.mockImplementation(async () => {
			events.push('adopted');
			return { kind: 'available', value: { loginsAdopted: 1 } };
		});
	const request = (): Promise<Response> =>
		worker.fetch(new Request('https://auth.example.invalid/sign-in'), bindings, {
			waitUntil: () => undefined,
		});

	const statuses = [await request(), await request(), await request()].map(
		(response) => response.status,
	);

	// A failed run is not remembered as done, and never keeps a request from being served.
	expect(statuses).toEqual([204, 204, 204]);
	expect(events).toEqual(['adoption failed', 'served', 'adopted', 'served', 'served']);
});
