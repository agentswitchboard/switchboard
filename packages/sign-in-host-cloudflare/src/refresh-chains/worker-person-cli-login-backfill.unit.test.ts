import {
	organizationIdSchema,
	personIdSchema,
	runPersonCliLoginBackfill,
	uuid7Schema,
} from '@agent-collaboration/sign-in-core';
import type { AuthBffService } from '@agent-collaboration/sign-in-core/better-auth';
import { beforeEach, expect, it, vi } from 'vitest';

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

it('serves nothing until the older CLI logins are adopted, and adopts once per isolate', async () => {
	const { default: worker } = await import('#sign-in-host-cloudflare/index');
	const request = (): Promise<Response> =>
		worker.fetch(new Request('https://auth.example.invalid/sign-in'), bindings, {
			waitUntil: () => undefined,
		});

	const statuses = [await request(), await request(), await request()].map(
		(response) => response.status,
	);

	expect(statuses).toEqual([503, 204, 204]);
	expect(events).toEqual(['adoption failed', 'adopted', 'served', 'served']);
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
