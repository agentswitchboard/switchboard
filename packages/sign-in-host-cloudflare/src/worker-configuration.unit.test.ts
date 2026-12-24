import {
	stagingVerificationOwnerSessionPath,
	user,
	trustedSignInClientAddressHeader,
} from '@agent-collaboration/sign-in-core';
import { createSignInHttpHandler } from '@agent-collaboration/sign-in-core/better-auth';
import { expect, it, vi } from 'vitest';

import {
	assertSingleTenantWorkerBindings,
	signInWorkerConfiguration,
} from '#sign-in-host-cloudflare/worker-configuration';

const stagingSecret = 'fixture-staging-secret-'.repeat(2);

function fixtureBindings(
	issuer: string,
	unexpectedStorage: () => never,
): Omit<AuthWorkerEnv, 'DB'> & {
	DB: {
		prepare: () => never;
		batch: () => never;
		exec: () => never;
		dump: () => never;
		withSession: () => never;
	};
} {
	const limiter = { limit: async () => ({ success: true }) } satisfies RateLimit;
	const bindings = {
		DB: {
			prepare: unexpectedStorage,
			batch: unexpectedStorage,
			exec: unexpectedStorage,
			dump: unexpectedStorage,
			withSession: unexpectedStorage,
		},
		CENTRAL: { fetch: unexpectedStorage, connect: unexpectedStorage },
		SIGN_IN_DB_IDENTITY: '019f0000-0000-7000-8000-000000000001',
		SIGN_IN_KEY_WRAP_KEKS: JSON.stringify([
			{
				kek_id: '019f0000-0000-7000-8000-000000000002',
				generation: 1,
				role: 'write',
				key_b64url: 'A'.repeat(43),
			},
		]),
		SIGN_IN_ATTEMPTS: limiter,
		AUTH_REQUESTS: limiter,
		PERSON_LINK_TOKENS: limiter,
		SIGN_IN_CONFIGURATION: JSON.stringify({
			issuer,
			mode: 'private',
			ownerEmail: 'owner@example.invalid',
			toolPortalOrigin: 'https://portal.example.invalid',
			managementAudience: 'https://portal.example.invalid/management',
			centralIdentityAudience: 'https://central.example.invalid/identity',
			centralAdminAudience: 'https://central.example.invalid/admin',
			centralWebLinkAudience: 'central-ws-web',
			centralCliLinkAudience: 'central-ws-cli',
			centralWebSocketOrigin: 'wss://central.example.invalid',
			centralPublicOrigin: 'https://central.example.invalid',
			adminPageClientId: 'admin-page-local',
			ownerFleetCliClientId: 'owner-fleet-cli-local',
			organizationStatementLifetimeSeconds: 10_368_000,
			organizationIds: ['11111111-1111-7111-8111-111111111111'],
			ownerCliClientId: 'owner-cli-local',
			ownerCliRedirectUri: 'http://127.0.0.1/callback',
			turnstile: { kind: 'deployed', siteKey: 'fixture-site-key' },
		}),
		GOOGLE_CLIENT_ID: 'fixture-google',
		GITHUB_CLIENT_ID: 'fixture-github',
		TURNSTILE_SECRET_KEY: 'fixture-turnstile-secret',
		AUTH_SECRET: 'fixture-auth-secret-'.repeat(2),
		GOOGLE_CLIENT_SECRET: 'fixture-google-secret',
		GITHUB_CLIENT_SECRET: 'fixture-github-secret',
	} satisfies AuthWorkerEnv;
	return bindings;
}

it.each([
	'https://getagentswitchboard.com',
	'https://auth.getagentswitchboard.com',
	'https://getagentswitchboard.dev',
	'https://auth.getagentswitchboard.dev',
])(
	'keeps the staging route unoffered on %s and refuses any supplied staging binding',
	async (issuer): Promise<void> => {
		const unexpectedStorage = vi.fn((): never => {
			throw new Error('The staging refusal must precede storage');
		});
		const bindings = fixtureBindings(issuer, unexpectedStorage);

		const production = signInWorkerConfiguration(bindings);
		expect(production.configuration.stagingVerificationEntry).toBeUndefined();
		expect(production.stagingVerificationSecret).toEqual({ kind: 'absent' });
		const response = await createSignInHttpHandler(production)(
			new Request(new URL(stagingVerificationOwnerSessionPath, issuer), {
				method: 'POST',
				headers: {
					authorization: `Bearer ${stagingSecret}`,
					'content-type': 'application/json',
					[trustedSignInClientAddressHeader]: '192.0.2.10',
				},
				body: '{}',
			}),
		);
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: 'not-found' });
		expect(response.headers.has('set-cookie')).toBe(false);

		for (const supplied of [stagingSecret, 'short-fixture', '', 123]) {
			const contaminated = { ...bindings, STAGING_VERIFICATION_SECRET: supplied };
			expect(() => signInWorkerConfiguration(contaminated)).toThrow(
				/^Remove the staging verification secret from the production Worker$/u,
			);
		}
		expect(unexpectedStorage).not.toHaveBeenCalled();
		const withSession = vi.fn((): D1DatabaseSession => ({
			prepare: unexpectedStorage,
			batch: unexpectedStorage,
			getBookmark: () => null,
		}));
		const requestBindings = { ...bindings, DB: { ...bindings.DB, withSession } };
		const firstRequest = signInWorkerConfiguration(requestBindings);
		const secondRequest = signInWorkerConfiguration(requestBindings);
		expect(firstRequest.openDatabase()).toBe(firstRequest.openDatabase());
		expect(withSession).toHaveBeenCalledTimes(1);
		expect(secondRequest.openDatabase()).not.toBe(firstRequest.openDatabase());
		expect(withSession).toHaveBeenCalledTimes(2);
		expect(secondRequest.configuration).toBe(firstRequest.configuration);
		expect(Object.isFrozen(firstRequest.configuration)).toBe(true);
	},
);

it.each(['ORG_VAULT', 'BILLING_DB', 'TENANT_ROUTER', 'PORTAL_ADMIN'])(
	'refuses the multi-tenant binding %s before storage, even with a cached configuration',
	(name: string): void => {
		// Arrange
		const unexpectedStorage = vi.fn(unexpectedRootStorage);
		const bindings = fixtureBindings('https://auth.example.invalid', unexpectedStorage);
		expect(() => assertSingleTenantWorkerBindings({ ...bindings })).not.toThrow();
		signInWorkerConfiguration(bindings);
		for (const supplied of [{ fetch: unexpectedStorage }, 'fixture', '', null]) {
			const contaminated = { ...bindings, [name]: supplied };
			// Act / Assert
			expect(() => signInWorkerConfiguration(contaminated)).toThrow(
				`Single-tenant public Worker refuses forbidden multi-tenant binding: ${name}`,
			);
		}
		expect(unexpectedStorage).not.toHaveBeenCalled();
	},
);

it('refuses a multi-tenant configuration mode before storage', (): void => {
	const unexpectedStorage = vi.fn(unexpectedRootStorage);
	const bindings = fixtureBindings('https://auth.example.invalid', unexpectedStorage);
	const configuration: unknown = JSON.parse(bindings.SIGN_IN_CONFIGURATION);
	const multiTenant = {
		...bindings,
		SIGN_IN_CONFIGURATION: JSON.stringify(
			Object.assign({}, configuration, { mode: 'multi-tenant' }),
		),
	};

	expect(() => signInWorkerConfiguration(multiTenant)).toThrow(/"mode"/u);
	expect(unexpectedStorage).not.toHaveBeenCalled();
});

function unexpectedRootStorage(): never {
	throw new Error('Unexpected root storage call');
}

it('shares one primary session across store reads and atomic batches per request', async () => {
	const recordings: { queries: string[]; reads: number; batches: number }[] = [];
	const withSession = vi.fn((_constraint?: D1SessionBookmark): D1DatabaseSession => {
		const recording = { queries: Array<string>(), reads: 0, batches: 0 };
		recordings.push(recording);
		function raw<TValue = unknown[]>(options: {
			columnNames: true;
		}): Promise<[string[], ...TValue[]]>;
		function raw<TValue = unknown[]>(options?: { columnNames?: false }): Promise<TValue[]>;
		async function raw(options?: { columnNames?: boolean }): Promise<unknown[]> {
			recording.reads += 1;
			return options?.columnNames === true ? [[]] : [];
		}
		function statement(): D1PreparedStatement {
			return {
				bind: statement,
				first: async () => null,
				run: async <TValue>() => emptyResult<TValue>(),
				all: async <TValue>() => emptyResult<TValue>(),
				raw,
			};
		}
		return {
			prepare(query) {
				recording.queries.push(query);
				return statement();
			},
			async batch<TValue>(statements: D1PreparedStatement[]): Promise<D1Result<TValue>[]> {
				recording.batches += 1;
				return statements.map(() => emptyResult<TValue>());
			},
			getBookmark: () => null,
		};
	});
	const fixture = fixtureBindings('https://getagentswitchboard.com', unexpectedRootStorage);
	const bindings = { ...fixture, DB: { ...fixture.DB, withSession } };
	const firstRequest = signInWorkerConfiguration(bindings);
	const secondRequest = signInWorkerConfiguration(bindings);

	async function exerciseRequest(request: typeof firstRequest): Promise<void> {
		expect(await request.store.resources.exists('resource-one')).toEqual({
			kind: 'available',
			value: false,
		});
		expect(await request.store.resources.exists('resource-two')).toEqual({
			kind: 'available',
			value: false,
		});
		const firstQuery = request.openDatabase().delete(user).returning({ id: user.id });
		const secondQuery = request.openDatabase().delete(user).returning({ id: user.id });
		expect(await request.platform.runAtomically([firstQuery])).toEqual({
			kind: 'committed',
			rows: [[]],
		});
		expect(await request.platform.runAtomically([secondQuery])).toEqual({
			kind: 'committed',
			rows: [[]],
		});
	}
	await exerciseRequest(firstRequest);
	await exerciseRequest(secondRequest);

	expect(withSession.mock.calls).toEqual([['first-primary'], ['first-primary']]);
	expect(recordings.map(({ reads, batches }) => ({ reads, batches }))).toEqual([
		{ reads: 2, batches: 2 },
		{ reads: 2, batches: 2 },
	]);
	expect(
		recordings.map(({ queries }) => [...new Set(queries.map((query) => query.split(' ')[0]))]),
	).toEqual([
		['select', 'delete'],
		['select', 'delete'],
	]);
});

function emptyResult<TValue>(): D1Result<TValue> {
	return {
		success: true,
		results: [],
		meta: {
			duration: 0,
			size_after: 0,
			rows_read: 0,
			rows_written: 0,
			last_row_id: 0,
			changed_db: false,
			changes: 0,
		},
	};
}
