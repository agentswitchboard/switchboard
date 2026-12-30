import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { expect, it, vi } from 'vitest';

import {
	createSignInHttpHandler,
	type SignInHttpConfiguration,
} from '#sign-in-core/better-auth/sign-in-http-handler';
import { respondToStagingVerificationEntry } from '#sign-in-core/better-auth/staging-verification-entry';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import {
	parseStagingVerificationSecret,
	type StagingVerificationSecret,
} from '#sign-in-core/contracts/staging-verification-secret';
import type { SignInRequestClass } from '#sign-in-core/request-limits/request-limit-policy';
import { stagingVerificationOwnerSessionPath } from '#sign-in-core/staging-verification/staging-verification-request';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';

const issuer = 'http://127.0.0.1:9000';
const stagingSecret = 'staging-verification-secret-'.repeat(2);
const entryUrl = `${issuer}${stagingVerificationOwnerSessionPath}`;

/**
 * The real HTTP handler over a store whose every read fails. A refusal that answers before the
 * store proves no store work ran; the limiter records which class each request was counted under.
 */
function stagingHandler(props: {
	readonly entry: 'enabled' | 'omitted';
	readonly secret: StagingVerificationSecret | undefined;
	/** The class the limiter refuses; every other class is allowed. */
	readonly limitedClass?: SignInRequestClass;
	/** The host's `AUTH_SECRET`; a test-only value unless a case makes it the staging secret. */
	readonly authSecret?: string;
	/**
	 * An issuer put in place after the schema has parsed: a configuration that never came through
	 * the schema, which the handler must refuse on its own.
	 */
	readonly issuerAfterParse?: string;
}): {
	readonly handle: (
		init: RequestInit & { readonly path?: string; readonly url?: string },
	) => Promise<Response>;
	readonly storeQueries: () => number;
	readonly limitedClasses: readonly SignInRequestClass[];
	readonly provider: SignInHttpConfiguration;
} {
	let storeQueries = 0;
	const limitedClasses: SignInRequestClass[] = [];
	const database = drizzle(
		async (sql) => {
			// The provider's own startup read of its OAuth resource is not the entry's.
			if (!sql.includes('from "oauthResource"')) storeQueries += 1;
			throw new Error('Controlled unavailable store');
		},
		{ schema: signInSchema },
	);
	const platform = {
		requestLimiter: {
			allow: async ({ requestClass }) => {
				limitedClasses.push(requestClass);
				return requestClass === props.limitedClass
					? { kind: 'limited', retryAfterSeconds: 60 }
					: { kind: 'allowed' };
			},
		},
		clock: { now: () => epochMillisecondsSchema.parse(2_208_988_800_000) },
		deadlines: {
			start: () => ({ signal: new AbortController().signal, cancel: (): void => undefined }),
		},
		ids: { nextId: () => uuid7Schema.parse('11111111-1111-7111-8111-111111111111') },
		runAtomically: async () => ({ kind: 'failed', reason: 'database-error' }),
		centralClient: {
			readStatementDigest: async () => ({ kind: 'unavailable', reason: 'unavailable' }),
			pushAuthorizationRevision: async () => ({ kind: 'unknown', reason: 'unavailable' }),
			provisionOrganization: async () => ({ kind: 'unknown', reason: 'unavailable' }),
		},
		log: (): void => undefined,
		crypto: globalThis.crypto,
	} satisfies SignInPlatform;
	const parsedConfiguration = signInConfigurationSchema.parse({
		issuer,
		mode: 'private',
		ownerEmail: 'owner@example.invalid',
		toolPortalOrigin: 'https://portal.invalid',
		managementAudience: 'https://portal.invalid/management',
		centralIdentityAudience: 'https://central.example.invalid/identity',
		centralAdminAudience: 'https://central.example.invalid/admin',
		centralWebLinkAudience: 'https://central.example.invalid/ws-web',
		centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
		centralWebSocketOrigin: 'ws://127.0.0.1:9100',
		centralPublicOrigin: 'http://127.0.0.1:9100',
		adminPageClientId: 'admin-page-local',
		ownerFleetCliClientId: 'owner-fleet-cli-local',
		organizationStatementLifetimeSeconds: 10_368_000,
		organizationIds: ['22222222-2222-7222-8222-222222222222'],
		ownerCliClientId: 'owner-cli',
		ownerCliRedirectUri: 'http://127.0.0.1/callback',
		turnstile: { kind: 'local', siteKey: 'test-only-site-key' },
		...(props.entry === 'enabled' ? { stagingVerificationEntry: { kind: 'enabled' } } : {}),
	});
	const configuration =
		props.issuerAfterParse === undefined
			? parsedConfiguration
			: { ...parsedConfiguration, issuer: props.issuerAfterParse };
	const store = createSignInStore({
		openDatabase: () => database,
		platform,
		ownerEmail: configuration.ownerEmail,
	});
	const httpConfiguration: SignInHttpConfiguration = {
		openDatabase: () => database,
		store,
		platform,
		configuration,
		secret: props.authSecret ?? 'test-only-provider-secret-'.repeat(3),
		turnstileSecret: { kind: 'missing' },
		google: { clientId: 'test-google', clientSecret: 'test-only-google-secret' },
		github: { clientId: 'test-github', clientSecret: 'test-only-github-secret' },
		...(props.secret === undefined ? {} : { stagingVerificationSecret: props.secret }),
	};
	const handler = createSignInHttpHandler(httpConfiguration);
	return {
		storeQueries: () => storeQueries,
		limitedClasses,
		provider: httpConfiguration,
		handle: async ({ path, url, ...init }) =>
			handler(new Request(url ?? (path === undefined ? entryUrl : `${issuer}${path}`), init)),
	};
}

/** A well-formed request to the offered entry; each case changes one thing about it. */
function entryRequest(overrides: {
	readonly method?: string;
	readonly headers?: Readonly<Record<string, string>>;
	readonly body?: string;
}): RequestInit {
	const method = overrides.method ?? 'POST';
	return {
		method,
		headers: {
			authorization: `Bearer ${stagingSecret}`,
			'content-type': 'application/json',
			...overrides.headers,
		},
		...(method === 'GET' || method === 'HEAD' ? {} : { body: overrides.body ?? '{}' }),
	};
}

it.each([
	['the configuration omits the entry', 'omitted', parseStagingVerificationSecret(stagingSecret)],
	['the host has no staging secret', 'enabled', undefined],
	['the host secret is absent', 'enabled', parseStagingVerificationSecret(undefined)],
	['the host secret is empty', 'enabled', parseStagingVerificationSecret('')],
	['the host secret is under 32 bytes', 'enabled', parseStagingVerificationSecret('a'.repeat(31))],
	['the host secret is not text', 'enabled', parseStagingVerificationSecret(123)],
] as const)(
	'is an ordinary unoffered route when %s: the same 404 as any unknown path, counted as other',
	async (_case, entry, secret): Promise<void> => {
		// Arrange
		const host = stagingHandler({ entry, secret });

		// Act: the well-formed staging request, and a path the service never offers.
		const staging = await host.handle(entryRequest({}));
		const unknown = await host.handle({ ...entryRequest({}), path: '/api/never-offered' });

		// Assert: byte-for-byte the generic refusal, with no store work and no staging bucket.
		expect(staging.status).toBe(404);
		expect(await staging.text()).toBe('{"error":"not-found"}');
		expect(staging.headers.has('set-cookie')).toBe(false);
		expect([...staging.headers]).toEqual([...unknown.headers]);
		expect(await unknown.text()).toBe('{"error":"not-found"}');
		expect(host.limitedClasses).toEqual(['other', 'other']);
		expect(host.storeQueries()).toBe(0);
	},
);

it.each([
	['the staging secret is the auth secret', { authSecret: stagingSecret }, {}],
	[
		'a configuration that skipped the schema names a production issuer',
		{ issuerAfterParse: 'https://auth.getagentswitchboard.com' },
		{ url: `https://auth.getagentswitchboard.com${stagingVerificationOwnerSessionPath}` },
	],
	[
		'the request reached this host under another loopback origin',
		{},
		{ url: `http://localhost:9000${stagingVerificationOwnerSessionPath}` },
	],
	[
		'the request reached this host under a custom domain',
		{},
		{ url: `https://auth.getagentswitchboard.com${stagingVerificationOwnerSessionPath}` },
	],
	[
		'a cached offering did not preserve the configured issuer spelling',
		{ issuerAfterParse: 'http://LOCALHOST:9000' },
		{ url: `http://localhost:9000${stagingVerificationOwnerSessionPath}` },
	],
	[
		'Host disagrees with the request URL authority',
		{},
		entryRequest({ headers: { host: 'auth.getagentswitchboard.com' } }),
	],
] as const)(
	'is an ordinary unoffered route when %s, even with both locks configured',
	async (_case, options, target): Promise<void> => {
		// Arrange
		const host = stagingHandler({
			entry: 'enabled',
			secret: parseStagingVerificationSecret(stagingSecret),
			...options,
		});

		// Act
		const answer = await host.handle({ ...entryRequest({}), ...target });

		// Assert
		expect(answer.status).toBe(404);
		expect(await answer.text()).toBe('{"error":"not-found"}');
		expect(answer.headers.has('set-cookie')).toBe(false);
		expect(host.limitedClasses).toEqual(['other']);
		expect(host.storeQueries()).toBe(0);
	},
);

function unexpectedStagingCrypto(): never {
	throw new Error('Origin refusal must precede crypto');
}

it.each([
	['production issuer', 'https://auth.getagentswitchboard.dev', issuer, entryUrl, {}],
	['noncanonical issuer', 'http://127.1:9000', issuer, entryUrl, {}],
	['offering for a different staging issuer', 'http://localhost:9000', issuer, entryUrl, {}],
	[
		'foreign request origin',
		issuer,
		issuer,
		'http://localhost:9000' + stagingVerificationOwnerSessionPath,
		{},
	],
	['another request path', issuer, issuer, issuer + '/api/other', {}],
	['request fragment', issuer, issuer, entryUrl + '#', {}],
	['mismatched Host', issuer, issuer, entryUrl, { host: '127.0.0.1:9001' }],
] as const)(
	'refuses %s at the effect boundary even when called with an offered entry',
	async (_case, configuredIssuer, issuerOrigin, url, headers): Promise<void> => {
		const fixture = stagingHandler({
			entry: 'enabled',
			secret: parseStagingVerificationSecret(stagingSecret),
			issuerAfterParse: configuredIssuer,
		});
		const expectedSecretDigest = vi.fn(async (): Promise<Uint8Array> => new Uint8Array(32));
		const digest = vi.fn(async (): Promise<ArrayBuffer> => new ArrayBuffer(32));
		const { provider } = fixture;
		const answer = await respondToStagingVerificationEntry({
			request: new Request(url, entryRequest({ headers })),
			offering: { kind: 'offered', issuerOrigin, expectedSecretDigest },
			provider: {
				...provider,
				platform: {
					...provider.platform,
					crypto: {
						getRandomValues: unexpectedStagingCrypto,
						subtle: {
							digest,
							generateKey: unexpectedStagingCrypto,
							exportKey: unexpectedStagingCrypto,
							importKey: unexpectedStagingCrypto,
							deriveKey: unexpectedStagingCrypto,
							encrypt: unexpectedStagingCrypto,
							decrypt: unexpectedStagingCrypto,
							sign: unexpectedStagingCrypto,
						},
					},
				},
			},
		});

		expect(answer.status).toBe(404);
		expect(await answer.json()).toEqual({ error: 'not-found' });
		expect(answer.headers.has('set-cookie')).toBe(false);
		expect(digest).not.toHaveBeenCalled();
		expect(expectedSecretDigest).not.toHaveBeenCalled();
		expect(fixture.storeQueries()).toBe(0);
	},
);

it.each([
	['GET', entryRequest({ method: 'GET' }), 405, 'method-not-allowed'],
	['PUT', entryRequest({ method: 'PUT' }), 405, 'method-not-allowed'],
	['an Upgrade', entryRequest({ headers: { upgrade: 'websocket' } }), 403, 'upgrade-refused'],
	['an Origin', entryRequest({ headers: { origin: issuer } }), 403, 'browser-context-refused'],
	[
		'Sec-Fetch-Site',
		entryRequest({ headers: { 'sec-fetch-site': 'same-origin' } }),
		403,
		'browser-context-refused',
	],
	[
		'Sec-Fetch-Mode',
		entryRequest({ headers: { 'sec-fetch-mode': 'cors' } }),
		403,
		'browser-context-refused',
	],
	[
		'a cookie',
		entryRequest({ headers: { cookie: 'better-auth.session_token=x' } }),
		401,
		'credential-ambiguous',
	],
	[
		'no credential',
		{ method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
		401,
		'credential-refused',
	],
	[
		'a Basic credential',
		entryRequest({ headers: { authorization: `Basic ${btoa(`owner:${stagingSecret}`)}` } }),
		401,
		'credential-refused',
	],
	[
		'a wrong secret of the same length',
		entryRequest({ headers: { authorization: `Bearer ${'x'.repeat(stagingSecret.length)}` } }),
		401,
		'credential-refused',
	],
	[
		'the secret with one more byte',
		entryRequest({ headers: { authorization: `Bearer ${stagingSecret}x` } }),
		401,
		'credential-refused',
	],
	[
		'the secret as a prefix',
		entryRequest({ headers: { authorization: `Bearer ${stagingSecret.slice(0, -1)}` } }),
		401,
		'credential-refused',
	],
	[
		'a form body',
		entryRequest({ headers: { 'content-type': 'application/x-www-form-urlencoded' } }),
		415,
		'content-type-refused',
	],
	[
		'JSON with a charset parameter',
		entryRequest({ headers: { 'content-type': 'application/json; charset=utf-8' } }),
		415,
		'content-type-refused',
	],
	[
		'an unknown field',
		entryRequest({ body: '{"email":"x@example.invalid"}' }),
		400,
		'invalid-request',
	],
	['a JSON array', entryRequest({ body: '[]' }), 400, 'invalid-request'],
	['an own __proto__ key', entryRequest({ body: '{"__proto__":{}}' }), 400, 'invalid-request'],
	[
		'a query string',
		{ ...entryRequest({}), path: `${stagingVerificationOwnerSessionPath}?x=1` },
		400,
		'invalid-request',
	],
	[
		'an empty query',
		{ ...entryRequest({}), path: `${stagingVerificationOwnerSessionPath}?` },
		400,
		'invalid-request',
	],
	[
		'two Authorization lines, joined',
		entryRequest({
			headers: { authorization: `Bearer ${stagingSecret}, Bearer ${stagingSecret}` },
		}),
		401,
		'credential-refused',
	],
	[
		'two Content-Type lines, joined',
		entryRequest({ headers: { 'content-type': 'application/json, application/json' } }),
		415,
		'content-type-refused',
	],
	['an empty body', entryRequest({ body: '' }), 400, 'invalid-request'],
	[
		'a body over 1 KiB',
		entryRequest({ body: `{"x":"${'a'.repeat(1024)}"}` }),
		413,
		'request-too-large',
	],
] as const)(
	'refuses %s before any store work, privately and with no cookie',
	async (_case, init, status, error): Promise<void> => {
		// Arrange
		const host = stagingHandler({
			entry: 'enabled',
			secret: parseStagingVerificationSecret(stagingSecret),
		});

		// Act
		const answer = await host.handle(init);

		// Assert
		expect(answer.status).toBe(status);
		expect(await answer.json()).toEqual({ error });
		expect(answer.headers.get('cache-control')).toBe('no-store');
		expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
		expect(answer.headers.has('set-cookie')).toBe(false);
		if (status === 405) expect(answer.headers.get('allow')).toBe('POST');
		expect(host.limitedClasses).toEqual(['staging-verification-entry']);
		expect(host.storeQueries()).toBe(0);
	},
);

it('answers 429 before deciding once the staging bucket is spent, with no store work', async (): Promise<void> => {
	// Arrange: a limiter that refuses only the staging class.
	const host = stagingHandler({
		entry: 'enabled',
		secret: parseStagingVerificationSecret(stagingSecret),
		limitedClass: 'staging-verification-entry',
	});

	// Act: a request that would otherwise be admitted.
	const refused = await host.handle(entryRequest({}));

	// Assert
	expect(refused.status).toBe(429);
	expect(await refused.json()).toEqual({ error: 'rate-limited' });
	expect(refused.headers.get('retry-after')).toBe('60');
	expect(host.limitedClasses).toEqual(['staging-verification-entry']);
	expect(host.storeQueries()).toBe(0);
});
