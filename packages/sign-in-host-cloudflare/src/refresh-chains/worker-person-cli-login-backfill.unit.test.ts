import {
	organizationIdSchema,
	personIdSchema,
	runPersonCliLoginBackfill,
	uuid7Schema,
} from '@agent-collaboration/sign-in-core';
import type { AuthBffService } from '@agent-collaboration/sign-in-core/better-auth';
import { beforeEach, expect, it, vi } from 'vitest';

const events: string[] = [];
const startup = { handlerFails: false };
const ownerCli = 'fixture-owner-cli';

vi.mock('cloudflare:workers', () => ({
	WorkerEntrypoint: class {
		readonly env = undefined;
	},
	tracing: undefined,
}));
vi.mock('#sign-in-host-cloudflare/worker-configuration', () => ({
	signInWorkerConfiguration: () => ({
		configuration: {
			ownerFleetCliClientId: ownerCli,
			machineLogin: { routerClientId: 'fixture-machine-router' },
		},
	}),
}));
vi.mock(import('@agent-collaboration/sign-in-core'), async (original) => ({
	...(await original()),
	runPersonCliLoginBackfill: vi.fn(),
}));
vi.mock(import('@agent-collaboration/sign-in-core/better-auth'), async (original) => ({
	...(await original()),
	createSignInHttpHandler: () => {
		if (startup.handlerFails) throw new Error('fixture startup fault');
		return async (): Promise<Response> => {
			events.push('served');
			return new Response(null, { status: 204 });
		};
	},
	createAuthBffService: (): AuthBffService => ({
		verifySession: unexpected,
		readSignedInRouteContext: unexpected,
		mintPersonLinkWebToken: unexpected,
		revokeSession: async () => {
			events.push('session revoked');
			return {
				ok: true,
				endSessionProof: 'fixture-proof',
				endSessionUrl: 'https://auth.example.invalid/end',
			};
		},
		executeOrganizationAction: async () => {
			events.push('organization changed');
			return { ok: false, refusal: { kind: 'role-insufficient' } };
		},
	}),
}));

function unexpected(): never {
	throw new Error('Unexpected call');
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

/** A new isolate: its modules load again, so no earlier run is remembered. */
beforeEach(() => {
	vi.resetModules();
	events.length = 0;
	startup.handlerFails = false;
	vi.mocked(runPersonCliLoginBackfill)
		.mockReset()
		.mockImplementationOnce(async () => {
			events.push('adoption failed');
			return { kind: 'store-unavailable', reason: 'database-error' };
		})
		.mockImplementation(async () => {
			events.push('adopted');
			return { kind: 'available', value: { loginsAdopted: 1 } };
		});
});

function refreshRequest(clientId: string): Request {
	return new Request('https://auth.example.invalid/api/auth/oauth2/token', {
		method: 'POST',
		body: new URLSearchParams({
			grant_type: 'refresh_token',
			client_id: clientId,
			refresh_token: 'fixture-refresh-token',
		}),
	});
}

/** Who asks, what they send, and the 503 they must get while the Worker cannot serve them. */
const callers = [
	{
		caller: 'a command line refreshing its login',
		request: () => refreshRequest(ownerCli),
		error: 'temporarily_unavailable',
		headers: { 'retry-after': '5', 'x-content-type-options': 'nosniff', pragma: null },
	},
	{
		caller: 'a machine refreshing its enrollment',
		request: () => refreshRequest('fixture-machine-enrollment'),
		error: 'temporarily_unavailable',
		headers: { 'retry-after': '5', 'x-content-type-options': null, pragma: 'no-cache' },
	},
	{
		caller: 'a browser opening the sign-in page',
		request: () => new Request('https://auth.example.invalid/sign-in'),
		error: 'sign-in-unavailable',
		headers: { 'retry-after': null, 'x-content-type-options': 'nosniff', pragma: null },
	},
] as const;

async function openWorker(): Promise<(request: Request) => Promise<Response>> {
	const { default: worker } = await import('#sign-in-host-cloudflare/index');
	return (request) => worker.fetch(request, bindings, { waitUntil: () => undefined });
}

async function requireUnavailable(
	response: Response,
	{ error, headers }: (typeof callers)[number],
): Promise<void> {
	expect(response.status).toBe(503);
	expect(await response.json()).toEqual({ error });
	expect(response.headers.get('cache-control')).toBe('no-store');
	for (const [name, value] of Object.entries(headers))
		expect(response.headers.get(name), name).toBe(value);
}

it.each(callers)(
	'does not serve $caller until the older CLI logins are adopted, and adopts once per isolate',
	async (expected) => {
		const send = await openWorker();

		await requireUnavailable(await send(expected.request()), expected);
		expect(events).toEqual(['adoption failed']);

		expect((await send(expected.request())).status).toBe(204);
		expect((await send(expected.request())).status).toBe(204);
		expect(events).toEqual(['adoption failed', 'adopted', 'served', 'served']);
	},
);

it.each(callers)('answers $caller when its handler cannot start', async (expected) => {
	const send = await openWorker();
	vi.mocked(runPersonCliLoginBackfill)
		.mockReset()
		.mockResolvedValue({ kind: 'available', value: { loginsAdopted: 0 } });
	startup.handlerFails = true;

	await requireUnavailable(await send(expected.request()), expected);
	expect(events).toEqual([]);

	startup.handlerFails = false;
	expect((await send(expected.request())).status).toBe(204);
	expect(events).toEqual(['served']);
});

const fixtureId = '019f0000-0000-7000-8000-000000000002';
const browserSession = {
	sid: uuid7Schema.parse(fixtureId),
	sub: personIdSchema.parse(fixtureId),
};

/** The service binding's two mutating calls, on the bindings a Worker gives them. */
async function openAuthBff(): Promise<
	Pick<AuthBffService, 'revokeSession' | 'executeOrganizationAction'>
> {
	const { AuthBff } = await import('#sign-in-host-cloudflare/index');
	const worker = { env: bindings, ctx: { waitUntil: (): void => undefined } };
	return {
		revokeSession: (input) => AuthBff.prototype.revokeSession.call(worker, input),
		executeOrganizationAction: (input) =>
			AuthBff.prototype.executeOrganizationAction.call(worker, input),
	};
}

const unavailable = { ok: false, refusal: { kind: 'unavailable' } };

it('ends no browser session over the service binding until the older CLI logins are adopted', async () => {
	const bff = await openAuthBff();
	const revoke = (): ReturnType<typeof bff.revokeSession> =>
		bff.revokeSession({
			...browserSession,
			postLogoutRedirectUri: 'https://app.example.invalid/',
		});

	expect(await revoke()).toEqual(unavailable);
	expect(events).toEqual(['adoption failed']);
	expect(await revoke()).toMatchObject({ ok: true });
	expect(events).toEqual(['adoption failed', 'adopted', 'session revoked']);
});

it('changes no organization over the service binding until the older CLI logins are adopted', async () => {
	const bff = await openAuthBff();
	const change = (): ReturnType<typeof bff.executeOrganizationAction> =>
		bff.executeOrganizationAction({
			...browserSession,
			action: { kind: 'set-active', organizationId: organizationIdSchema.parse(fixtureId) },
		});

	expect(await change()).toEqual(unavailable);
	expect(events).toEqual(['adoption failed']);
	// The service's own answer comes through once it is reached.
	expect(await change()).toEqual({ ok: false, refusal: { kind: 'role-insufficient' } });
	expect(events).toEqual(['adoption failed', 'adopted', 'organization changed']);
});
