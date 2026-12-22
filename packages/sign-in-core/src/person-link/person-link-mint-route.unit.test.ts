import { expect, it } from 'vitest';

import type {
	PersonLinkClient,
	PersonLinkTokenClaims,
} from '#sign-in-core/contracts/person-link-token';
import { epochMillisecondsSchema, uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { fleetPermissionPolicyDigest } from '#sign-in-core/organizations/fleet-permission-policy-digest';
import type { PersonFleetAuthorizationSnapshot } from '#sign-in-core/organizations/person-fleet-issuance';
import type { PersonLinkMintBody } from '#sign-in-core/person-link/person-link-mint-body';
import {
	decidePersonLinkMint,
	type PersonLinkBrowserAuthentication,
	type PersonLinkCliAuthentication,
	type PersonLinkMintDecision,
	type PersonLinkMintPorts,
} from '#sign-in-core/person-link/person-link-mint-route';
import { signPersonLinkTokenProof } from '#sign-in-core/person-link/person-link-token-proof';
import {
	bindPersonProofCrypto,
	createPersonProofKey,
} from '#sign-in-core/person-link/person-proof-key';
import type { SignInStoreResult } from '#sign-in-core/storage/models/sign-in-database';
import { organizationIdSchema, personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const now = epochMillisecondsSchema.parse(2_208_988_800_000);
const issuer = 'https://sign-in.example.invalid';
const webAudience = 'central-ws-web';
const cliAudience = 'central-ws-cli';
const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-000000000001');
const tokenId = uuid7Schema.parse('019a3dce-2000-7000-8000-000000000004');
const caller = {
	personId: personIdSchema.parse('019a3dce-2000-7000-8000-000000000003'),
	sessionId: uuid7Schema.parse('019a3dce-2000-7000-8000-000000000005'),
};
const json = { 'content-type': 'application/json' };
const browser = {
	...json,
	cookie: 'session=fixture',
	origin: issuer,
	'sec-fetch-site': 'same-origin',
};
const proofCrypto = bindPersonProofCrypto(globalThis.crypto);
const proof = await signPersonLinkTokenProof(proofCrypto, {
	key: await createPersonProofKey(proofCrypto),
	htu: issuer + '/api/fleet/organizations/' + organizationId + '/ws/cli-token',
	accessToken: 'person-fleet-token',
	jti: '019a3dce-2000-7000-8000-0000000000d1',
	issuedAtSeconds: 2_208_988_800,
});
const cli = { ...json, authorization: 'DPoP person-fleet-token', dpop: proof };
const targetMachineId = '019a3dce-2000-7000-8000-0000000000ab';
const gateway = { client: 'tui-gateway', headers: cli, body: { targetMachineId } } as const;

const memberSnapshot: PersonFleetAuthorizationSnapshot = {
	sessionExpiresAt: epochMillisecondsSchema.parse(now + 3_600_000),
	organizationId,
	confirmation: { kind: 'unconfirmed' },
	memberRole: 'member',
	subject: { id: '019a3dce-2000-7000-8000-000000000002', revision: 1, state: 'active' },
	organizationFence: {
		revision: 1,
		state: 'active',
		permissionPolicyDigest: fleetPermissionPolicyDigest,
	},
};

interface Observed {
	readonly reads: string[];
	readonly browserSessions: number[];
	readonly cliCredentials: { readonly accessToken: string; readonly proof: string }[];
	/** One entry per body read: the decision reads it at most once, after every header check. */
	readonly bodyReads: number[];
}

async function decide(props: {
	readonly client: PersonLinkClient;
	readonly method?: string;
	readonly organizationSegment?: string;
	readonly headers: Readonly<Record<string, string>>;
	/** The body's JSON; `undefined` is a body that is not JSON. */
	readonly body?: unknown;
	readonly bodyRead?: PersonLinkMintBody;
	readonly browser?: PersonLinkBrowserAuthentication;
	readonly cli?: PersonLinkCliAuthentication;
	readonly snapshot?: SignInStoreResult<PersonFleetAuthorizationSnapshot | null>;
}): Promise<{ readonly decision: PersonLinkMintDecision; readonly observed: Observed }> {
	const observed: Observed = { reads: [], browserSessions: [], cliCredentials: [], bodyReads: [] };
	const body = 'body' in props ? props.body : {};
	const bodyRead: PersonLinkMintBody =
		props.bodyRead ?? (body === undefined ? { kind: 'not-json' } : { kind: 'json', value: body });
	const ports: PersonLinkMintPorts = {
		clock: { now: () => now },
		ids: { nextId: () => tokenId },
		permissionsForRole: (role) => (role === 'member' ? [] : null),
		authenticateBrowserSession: async () => {
			observed.browserSessions.push(1);
			return props.browser ?? { kind: 'authenticated', caller };
		},
		authenticateCliCredential: async (credential) => {
			observed.cliCredentials.push(credential);
			return props.cli ?? { kind: 'authenticated', caller, organizationId };
		},
		readAuthorizationSnapshot: async (_caller, organization) => {
			observed.reads.push(organization);
			return props.snapshot ?? { kind: 'available', value: memberSnapshot };
		},
	};
	const decision = await decidePersonLinkMint({
		request: {
			method: props.method ?? 'POST',
			client: props.client,
			organizationSegment: props.organizationSegment ?? organizationId,
			headers: new Headers(props.headers),
			readBody: async () => {
				observed.bodyReads.push(1);
				return bodyRead;
			},
		},
		configuration: {
			issuer,
			accessTokenSeconds: 300,
			centralWebLinkAudience: webAudience,
			centralCliLinkAudience: cliAudience,
		},
		ports,
	});
	return { decision, observed };
}

it('mints web claims for a live session from the issuer page: web audience and profile, sid, a fresh jti, 60 s', async (): Promise<void> => {
	// Arrange / Act
	const { decision, observed } = await decide({ client: 'web', headers: browser });

	// Assert: expected values are written out from central's PersonLinkClaims and the H2 profile.
	if (decision.kind !== 'authorized') throw new Error(`Refused: ${decision.reason}`);
	expect(decision.organizationId).toBe(organizationId);
	expect(decision.request).toEqual({});
	expect(observed.reads).toEqual([organizationId]);
	expect(decision.claims satisfies PersonLinkTokenClaims).toMatchObject({
		iss: issuer,
		aud: webAudience,
		token_profile: 'person-ws-web',
		sub: caller.personId,
		sid: caller.sessionId,
		jti: tokenId,
		organization_id: organizationId,
		iat: Math.floor(now / 1000),
		exp: Math.floor(now / 1000) + 60,
	});
});

it('mints CLI claims under the CLI audience and profile for a verified DPoP credential', async (): Promise<void> => {
	const { decision, observed } = await decide({ client: 'cli', headers: cli });
	if (decision.kind !== 'authorized') throw new Error(`Refused: ${decision.reason}`);
	expect(observed.cliCredentials).toEqual([{ accessToken: 'person-fleet-token', proof }]);
	expect(decision.claims).toMatchObject({
		aud: cliAudience,
		token_profile: 'person-ws-cli',
		sid: caller.sessionId,
	});
});

it.each([{ targetMachineId }, { targetMachineId, previousAttempt: 'not-opened' }])(
	'authorizes gateway request %j with CLI credentials and audience',
	async (body): Promise<void> => {
		const { decision, observed } = await decide({ ...gateway, body });
		expect(decision).toMatchObject({
			kind: 'authorized',
			organizationId,
			request: body,
			claims: {
				aud: cliAudience,
				token_profile: 'person-ws-tui-gateway',
				target_machine_id: targetMachineId,
			},
		});
		expect(observed).toEqual({
			bodyReads: [1],
			cliCredentials: [{ accessToken: 'person-fleet-token', proof }],
			browserSessions: [],
			reads: [organizationId],
		});
	},
);

it.each<Parameters<typeof decide>[0]>([
	{ client: 'web', headers: browser, body: { targetMachineId } },
	{ client: 'cli', headers: cli, body: { targetMachineId } },
	...[
		{},
		{ targetMachineId: 'bad' },
		{ targetMachineId: targetMachineId.toUpperCase() },
		{ targetMachineId, extra: true },
		{ targetMachineId, previousAttempt: 'opened' },
		undefined,
	].map((body) => ({ ...gateway, body })),
])(
	'refuses invalid $client body $body before credential or snapshot reads',
	async (input): Promise<void> => {
		const { decision, observed } = await decide(input);
		expect(decision).toEqual({ kind: 'refuse', status: 400, reason: 'invalid-request' });
		expect(observed).toEqual({
			bodyReads: [1],
			cliCredentials: [],
			browserSessions: [],
			reads: [],
		});
	},
);

it.each([
	['GET', cli, 405, 'method-not-allowed'],
	['POST', { ...cli, upgrade: 'websocket' }, 403, 'upgrade-refused'],
	['POST', { ...cli, cookie: 'c' }, 401, 'credential-ambiguous'],
	['POST', { ...cli, origin: issuer }, 403, 'browser-context-refused'],
	['POST', { ...cli, 'sec-fetch-dest': 'empty' }, 403, 'browser-context-refused'],
	['POST', { ...cli, dpop: 'first, second' }, 401, 'proof-refused'],
	['POST', { ...cli, 'content-type': 'text/plain' }, 415, 'content-type-refused'],
] as const)(
	'rejects gateway %s %j before reading the body',
	async (method, headers, status, reason): Promise<void> => {
		const { decision, observed } = await decide({ ...gateway, method, headers });
		expect(decision).toEqual({ kind: 'refuse', status, reason });
		expect(observed).toEqual({ bodyReads: [], cliCredentials: [], browserSessions: [], reads: [] });
	},
);

it('rejects a malformed gateway organization before authentication', async (): Promise<void> => {
	const { decision, observed } = await decide({ ...gateway, organizationSegment: 'invalid' });
	expect(decision).toEqual({ kind: 'refuse', status: 403, reason: 'organization-refused' });
	expect(observed.cliCredentials).toEqual([]);
	expect(observed.reads).toEqual([]);
});

it('carries the recovery request of a client whose last link did not open', async (): Promise<void> => {
	const { decision } = await decide({
		client: 'web',
		headers: browser,
		body: { previousAttempt: 'not-opened' },
	});
	expect(decision.kind === 'authorized' ? decision.request : null).toEqual({
		previousAttempt: 'not-opened',
	});
});

it.each<{
	readonly name: string;
	readonly input: Parameters<typeof decide>[0];
	readonly status: number;
	readonly reason: string;
}>([
	{
		name: 'web: a GET',
		input: { client: 'web', method: 'GET', headers: browser },
		status: 405,
		reason: 'method-not-allowed',
	},
	{
		name: 'web: an Upgrade header',
		input: { client: 'web', headers: { ...browser, upgrade: 'websocket' } },
		status: 403,
		reason: 'upgrade-refused',
	},
	{
		name: 'web: an Authorization header',
		input: { client: 'web', headers: { ...browser, authorization: 'DPoP t' } },
		status: 401,
		reason: 'credential-ambiguous',
	},
	{
		name: 'web: a DPoP header',
		input: { client: 'web', headers: { ...browser, dpop: proof } },
		status: 401,
		reason: 'credential-ambiguous',
	},
	{
		name: 'web: no Origin',
		input: { client: 'web', headers: { ...json, cookie: 'c' } },
		status: 403,
		reason: 'origin-refused',
	},
	{
		name: 'web: another origin',
		input: {
			client: 'web',
			headers: { ...browser, origin: 'https://sign-in.example.invalid:8443' },
		},
		status: 403,
		reason: 'origin-refused',
	},
	{
		name: 'web: two Origin values',
		input: { client: 'web', headers: { ...browser, origin: `${issuer}, ${issuer}` } },
		status: 403,
		reason: 'origin-refused',
	},
	{
		name: 'web: Origin null',
		input: { client: 'web', headers: { ...browser, origin: 'null' } },
		status: 403,
		reason: 'origin-refused',
	},
	{
		name: 'web: a same-site fetch',
		input: { client: 'web', headers: { ...browser, 'sec-fetch-site': 'same-site' } },
		status: 403,
		reason: 'origin-refused',
	},
	{
		name: 'web: a cross-site fetch',
		input: { client: 'web', headers: { ...browser, 'sec-fetch-site': 'cross-site' } },
		status: 403,
		reason: 'origin-refused',
	},
	{
		name: 'web: a form content type',
		input: {
			client: 'web',
			headers: { ...browser, 'content-type': 'application/x-www-form-urlencoded' },
		},
		status: 415,
		reason: 'content-type-refused',
	},
	{
		name: 'web: text/plain',
		input: { client: 'web', headers: { ...browser, 'content-type': 'text/plain' } },
		status: 415,
		reason: 'content-type-refused',
	},
	{
		name: 'web: no content type',
		input: { client: 'web', headers: { cookie: 'c', origin: issuer } },
		status: 415,
		reason: 'content-type-refused',
	},
	{
		name: 'web: no cookie',
		input: { client: 'web', headers: { ...json, origin: issuer } },
		status: 401,
		reason: 'credential-missing',
	},
	{
		name: 'web: a body that is not JSON',
		input: { client: 'web', headers: browser, body: undefined },
		status: 400,
		reason: 'invalid-request',
	},
	{
		name: 'web: an unknown body key',
		input: { client: 'web', headers: browser, body: { previousAttempt: 'not-opened', x: 1 } },
		status: 400,
		reason: 'invalid-request',
	},
	{
		name: 'web: no live session',
		input: { client: 'web', headers: browser, browser: { kind: 'refused' } },
		status: 401,
		reason: 'session-required',
	},
	{
		name: 'web: an unavailable session read',
		input: { client: 'web', headers: browser, browser: { kind: 'unavailable' } },
		status: 503,
		reason: 'authorization-unavailable',
	},
	{
		name: 'cli: a cookie',
		input: { client: 'cli', headers: { ...cli, cookie: 'c' } },
		status: 401,
		reason: 'credential-ambiguous',
	},
	{
		name: 'cli: an Origin',
		input: { client: 'cli', headers: { ...cli, origin: issuer } },
		status: 403,
		reason: 'browser-context-refused',
	},
	{
		name: 'cli: Sec-Fetch-Site',
		input: { client: 'cli', headers: { ...cli, 'sec-fetch-site': 'none' } },
		status: 403,
		reason: 'browser-context-refused',
	},
	{
		name: 'cli: Sec-Fetch-Mode',
		input: { client: 'cli', headers: { ...cli, 'sec-fetch-mode': 'cors' } },
		status: 403,
		reason: 'browser-context-refused',
	},
	{
		name: 'cli: an Upgrade header',
		input: { client: 'cli', headers: { ...cli, upgrade: 'websocket' } },
		status: 403,
		reason: 'upgrade-refused',
	},
	{
		name: 'cli: a Bearer token',
		input: { client: 'cli', headers: { ...cli, authorization: 'Bearer t' } },
		status: 401,
		reason: 'proof-refused',
	},
	{
		name: 'cli: a DPoP token without a proof',
		input: { client: 'cli', headers: { ...json, authorization: 'DPoP t' } },
		status: 401,
		reason: 'proof-refused',
	},
	{
		name: 'cli: two proofs',
		input: { client: 'cli', headers: { ...cli, dpop: 'proof-a, proof-b' } },
		status: 401,
		reason: 'proof-refused',
	},
	{
		name: 'cli: a refused proof',
		input: { client: 'cli', headers: cli, cli: { kind: 'refused' } },
		status: 401,
		reason: 'proof-refused',
	},
	{
		name: 'cli: an unavailable verifier',
		input: { client: 'cli', headers: cli, cli: { kind: 'unavailable' } },
		status: 503,
		reason: 'authorization-unavailable',
	},
	{
		name: 'an organization that is not a UUIDv7',
		input: { client: 'web', headers: browser, organizationSegment: 'not-an-organization' },
		status: 403,
		reason: 'organization-refused',
	},
	{
		name: 'a non-member',
		input: {
			client: 'web',
			headers: browser,
			snapshot: { kind: 'available', value: { ...memberSnapshot, memberRole: null } },
		},
		status: 403,
		reason: 'organization-refused',
	},
	{
		name: 'an ended session',
		input: { client: 'cli', headers: cli, snapshot: { kind: 'available', value: null } },
		status: 401,
		reason: 'session-required',
	},
	{
		name: 'an unavailable store',
		input: {
			client: 'web',
			headers: browser,
			snapshot: { kind: 'store-unavailable', reason: 'database-error' },
		},
		status: 503,
		reason: 'authorization-unavailable',
	},
])('refuses $name', async ({ input, status, reason }): Promise<void> => {
	const { decision } = await decide(input);
	expect(decision).toEqual({ kind: 'refuse', status, reason });
});

it.each<{ readonly name: string; readonly input: Parameters<typeof decide>[0] }>([
	{
		name: 'web: a cross-site fetch',
		input: { client: 'web', headers: { ...browser, 'sec-fetch-site': 'cross-site' } },
	},
	{
		name: 'web: a simple form post',
		input: { client: 'web', headers: { ...browser, 'content-type': 'text/plain' } },
	},
	{ name: 'cli: a cookie', input: { client: 'cli', headers: { ...cli, cookie: 'c' } } },
	{ name: 'cli: an Origin', input: { client: 'cli', headers: { ...cli, origin: issuer } } },
	{ name: 'web: a GET', input: { client: 'web', method: 'GET', headers: browser } },
	{
		name: 'web: an Upgrade',
		input: { client: 'web', headers: { ...browser, upgrade: 'websocket' } },
	},
	{
		name: 'web: another Origin',
		input: { client: 'web', headers: { ...browser, origin: 'https://evil.example' } },
	},
	{
		name: 'cli: Sec-Fetch-Dest',
		input: { client: 'cli', headers: { ...cli, 'sec-fetch-dest': 'empty' } },
	},
	{
		name: 'cli: no proof',
		input: { client: 'cli', headers: { ...json, authorization: 'DPoP t' } },
	},
])(
	'reads no body, authenticates, reads and mints nothing for a request refused by its shape: $name',
	async ({ input }): Promise<void> => {
		const { observed } = await decide(input);
		expect(observed).toEqual({ reads: [], browserSessions: [], cliCredentials: [], bodyReads: [] });
	},
);

it.each([{ client: 'cli', headers: cli, body: {} }, gateway] as const)(
	'F1: refuses $client mint for another organization before reading membership',
	async (input): Promise<void> => {
		// Arrange: the token names organization A; the mint asks for B, where the person is also a member.
		const tokenOrganizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000aa');

		// Act
		const { decision, observed } = await decide({
			...input,
			cli: { kind: 'authenticated', caller, organizationId: tokenOrganizationId },
		});

		// Assert
		expect(decision).toEqual({ kind: 'refuse', status: 403, reason: 'organization-refused' });
		expect(observed.reads).toEqual([]);
	},
);

it('never takes a browser session on the CLI route or a CLI credential on the web route', async (): Promise<void> => {
	const onCli = await decide({ client: 'cli', headers: cli });
	const onWeb = await decide({ client: 'web', headers: browser });
	expect([onCli.observed.browserSessions, onWeb.observed.cliCredentials]).toEqual([[], []]);
});

it.each(['sec-fetch-dest', 'sec-fetch-user', 'Sec-Fetch-Storage-Access', 'SEC-FETCH-SITE'])(
	'cli: refuses any Sec-Fetch-* header (%s) as a browser context, before any credential is read',
	async (header): Promise<void> => {
		// Act
		const { decision, observed } = await decide({
			client: 'cli',
			headers: { ...cli, [header]: '?1' },
		});

		// Assert
		expect(decision).toEqual({ kind: 'refuse', status: 403, reason: 'browser-context-refused' });
		expect(observed).toEqual({ reads: [], browserSessions: [], cliCredentials: [], bodyReads: [] });
	},
);

it.each([
	'application/json; charset=utf-8, text/plain',
	'application/json, text/plain',
	'application/json;',
	'application/json; charset',
	'application/json; charset=utf-8;',
	'application/json; =utf-8',
	'application/json; charset="utf-8, x"',
	'application/json garbage',
])('web: refuses the content type %j with 415', async (contentType): Promise<void> => {
	// Act
	const { decision } = await decide({
		client: 'web',
		headers: { ...browser, 'content-type': contentType },
	});

	// Assert
	expect(decision).toEqual({ kind: 'refuse', status: 415, reason: 'content-type-refused' });
});

it.each([
	'application/json',
	'Application/JSON',
	'application/json; charset=utf-8',
	'application/json;charset="utf-8"',
	'application/json ; charset=UTF-8 ; profile=x',
])('web: accepts the JSON content type %j', async (contentType): Promise<void> => {
	// Act
	const { decision } = await decide({
		client: 'web',
		headers: { ...browser, 'content-type': contentType },
	});

	// Assert
	expect(decision.kind).toBe('authorized');
});

it('web: a mint from the exact issuer Origin that names no Sec-Fetch-Site is accepted', async (): Promise<void> => {
	// Arrange: an older browser, or a non-browser same-origin client, sends no fetch metadata.
	const { 'sec-fetch-site': _site, ...withoutFetchSite } = browser;

	// Act
	const { decision } = await decide({ client: 'web', headers: withoutFetchSite });

	// Assert
	expect(decision.kind).toBe('authorized');
});

it.each<PersonLinkClient>(['web', 'cli', 'tui-gateway'])(
	'%s: a body read past the limit is 413 request-too-large, with nothing authenticated or read',
	async (client): Promise<void> => {
		// Act
		const { decision, observed } = await decide({
			client,
			headers: client === 'web' ? browser : cli,
			bodyRead: { kind: 'too-large' },
		});

		// Assert
		expect(decision).toEqual({ kind: 'refuse', status: 413, reason: 'request-too-large' });
		expect(observed).toEqual({
			reads: [],
			browserSessions: [],
			cliCredentials: [],
			bodyReads: [1],
		});
	},
);
