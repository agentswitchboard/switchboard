import {
	createPersonProofKey,
	personProofKeyThumbprint,
	type PersonLinkSocketEvent,
} from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import type { AuthTarget, FleetTarget } from '#sign-in-owner-cli/auth-target';
import {
	runCreateWorkspaceCommand,
	runFleetAdminCommand,
} from '#sign-in-owner-cli/fleet/fleet-admin-command';
import { runFleetCommand } from '#sign-in-owner-cli/fleet/fleet-cli-commands';
import { FleetCliTokenRefusal, type FleetCliIo } from '#sign-in-owner-cli/fleet/fleet-credential';
import type { PersonLinkConnection } from '#sign-in-owner-cli/fleet/person-link-connection';
import { createMemoryProofKeyStore } from '#sign-in-owner-cli/fleet/proof-key-store';

const target: FleetTarget = {
	issuer: 'https://sign-in.example.invalid',
	organizationId: '019a3dce-2000-7000-8000-000000000001',
	ownerCliRedirectUri: 'http://127.0.0.1/callback',
	centralAdminAudience: 'https://central.example.invalid/admin',
	centralPublicOrigin: 'https://central.example.invalid',
	ownerFleetCliClientId: 'owner-fleet-cli',
};
const createBody = {
	operationId: '019a3dce-2000-7000-8000-000000000004',
	name: 'research',
	description: '',
};
const ownWorkspace = {
	workspaceId: createBody.operationId,
	name: 'research',
	description: '',
	state: 'active',
} as const;

/** The JWS header or payload, read without verifying: the test checks what the CLI sent. */
function jwsPart(token: string, index: 0 | 1): Record<string, unknown> {
	return JSON.parse(Buffer.from(token.split('.')[index] ?? '', 'base64url').toString('utf8'));
}
const decodeProtectedHeader = (token: string): Record<string, unknown> => jwsPart(token, 0);
const decodeJwt = (token: string): Record<string, unknown> => jwsPart(token, 1);

function unsignedToken(claims: Readonly<Record<string, unknown>>): string {
	const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
	return `${part({ alg: 'none' })}.${part(claims)}.`;
}

/** What central does with the one call made on a dialled link: answer it, or never open the link. */
type LinkScript =
	| { readonly kind: 'answer'; readonly body: unknown }
	| { readonly kind: 'not-opened' }
	| { readonly kind: 'closed' };

/** Central's own `/ws/cli` for the target organization, as sign-in's mint names it. */
const centralCliUrl = `wss://central.example.invalid/v1/organizations/${target.organizationId}/ws/cli`;
const cliMintUrl = `https://sign-in.example.invalid/api/fleet/organizations/${target.organizationId}/ws/cli-token`;

/** One POST to sign-in's CLI mint, exactly as the CLI sent it. */
interface RecordedMint {
	readonly url: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
}

/** One link the CLI dialled at central, and the mint whose token it carried. */
interface OpenedLink {
	readonly url: string;
	readonly protocols: readonly string[];
	readonly mint: RecordedMint;
	readonly frames: string[];
	closed: boolean;
}

/** Sign-in's mint answer for the nth mint (1-based); a token and central's URL by default. */
type MintScript = (mint: number) => { readonly status: number; readonly body: unknown };
const mintedToken: MintScript = (mint) => ({
	status: 200,
	body: { token: `link-token-${String(mint)}`, url: centralCliUrl },
});

/**
 * A scripted token endpoint, CLI mint and central link: central's answers come from `links`, one
 * per dialled link, and sign-in's mint answers from `mint`.
 */
async function scenario(
	links: readonly LinkScript[],
	mint: MintScript = mintedToken,
): Promise<{
	readonly io: FleetCliIo;
	readonly mints: RecordedMint[];
	readonly opened: OpenedLink[];
	readonly refreshCalls: string[];
	readonly store: ReturnType<typeof createMemoryProofKeyStore>;
	readonly session: {
		readonly accessToken: string;
		readonly key: Awaited<ReturnType<typeof createPersonProofKey>>;
	};
}> {
	const key = await createPersonProofKey(globalThis.crypto);
	const store = createMemoryProofKeyStore(globalThis.crypto);
	await store.save({ key, refreshToken: 'refresh-1' });
	const opened: OpenedLink[] = [];
	const mints: RecordedMint[] = [];
	const refreshCalls: string[] = [];
	let ids = 0;
	const io: FleetCliIo = {
		crypto: globalThis.crypto,
		now: () => 2_208_988_800_000,
		nextId: () => {
			ids += 1;
			return `019a3dce-2000-7000-8000-${ids.toString(16).padStart(12, '0')}`;
		},
		browser: async () => {
			throw new Error('no browser in this case');
		},
		async fetch(input, init) {
			const url = new URL(String(input));
			if (url.pathname !== '/api/auth/oauth2/token') throw new Error('unexpected fetch');
			const form = new URLSearchParams(
				typeof init?.body === 'string'
					? init.body
					: init?.body instanceof URLSearchParams
						? init.body
						: '',
			);
			refreshCalls.push(form.get('refresh_token') ?? '');
			const jwk = decodeProtectedHeader(new Headers(init?.headers).get('dpop') ?? '').jwk;
			const thumbprint =
				jwk === undefined
					? ''
					: await personProofKeyThumbprint(globalThis.crypto, {
							privateKey: key.privateKey,
							publicJwk: jwk as typeof key.publicJwk,
						});
			return Response.json({
				access_token: unsignedToken({
					aud: target.centralAdminAudience,
					client_id: target.ownerFleetCliClientId,
					token_profile: 'person-fleet',
					cnf: { jkt: thumbprint },
				}),
				token_type: 'DPoP',
				refresh_token: `refresh-${refreshCalls.length + 1}`,
			});
		},
		async postJson(url, init) {
			mints.push({ url, headers: init.headers, body: init.body });
			return mint(mints.length);
		},
		async openPersonLink(props): Promise<PersonLinkConnection> {
			const script = links[opened.length];
			const lastMint = mints.at(-1);
			if (script === undefined || lastMint === undefined) throw new Error('unexpected person link');
			const link: OpenedLink = {
				url: props.url,
				protocols: props.protocols,
				mint: lastMint,
				frames: [],
				closed: false,
			};
			opened.push(link);
			if (script.kind === 'not-opened') return { kind: 'not-opened' };
			return {
				kind: 'open',
				close: () => {
					link.closed = true;
				},
				socket: {
					send: (text: string): void => {
						link.frames.push(text);
					},
					next: async (): Promise<PersonLinkSocketEvent> => {
						if (script.kind === 'closed') return { kind: 'closed', code: 4104 };
						const sent = JSON.parse(link.frames.at(-1) ?? '{}');
						return {
							kind: 'text',
							text: JSON.stringify({
								kind: 'centralCallReply',
								correlationId: sent.correlationId,
								result: {
									kind: 'answered',
									reply: {
										call: sent.request.call,
										envelope: { target: target.organizationId, body: script.body },
									},
								},
							}),
						};
					},
				},
			};
		},
	};
	return { io, mints, opened, refreshCalls, store, session: { accessToken: 'access-1', key } };
}

const answer = (body: unknown): LinkScript => ({ kind: 'answer', body });
const refusedFactor = answer({
	result: 'refused',
	reason: { kind: 'secondFactorRequired', withinSeconds: 900 },
});
const created = answer({ result: 'created', workspace: ownWorkspace });
const nameInUse = answer({ result: 'refused', reason: { kind: 'nameInUse' } });
const conflict = answer({ result: 'refused', reason: { kind: 'conflict' } });

/** The single call frame sent on one link. */
function sentCall(link: OpenedLink | undefined): { readonly call: string; readonly body: unknown } {
	const frame = JSON.parse(link?.frames[0] ?? '{}');
	return { call: frame.request?.call, body: frame.request?.envelope?.body };
}

it('mints at the CLI route with the DPoP credential and a POST proof bound to it, then dials central with only the two subprotocols', async (): Promise<void> => {
	// Arrange
	const world = await scenario([created]);

	// Act
	await runCreateWorkspaceCommand({
		target,
		store: world.store,
		session: world.session,
		body: createBody,
		io: world.io,
		confirmSecondFactor: async () => true,
	});

	// Assert
	const [link] = world.opened;
	const [mint] = world.mints;
	expect(world.mints).toHaveLength(1);
	expect(mint?.url).toBe(cliMintUrl);
	// No Origin, cookie or Sec-Fetch-* is ever sent: sign-in's CLI mint refuses a browser context.
	expect(Object.keys(mint?.headers ?? {}).toSorted()).toEqual([
		'authorization',
		'content-type',
		'dpop',
	]);
	expect(mint?.headers['authorization']).toBe('DPoP access-1');
	expect(mint?.headers['content-type']).toBe('application/json');
	expect(mint?.body).toBe('{}');
	const proof = decodeJwt(mint?.headers['dpop'] ?? '');
	expect(Object.keys(proof).toSorted()).toEqual(['ath', 'htm', 'htu', 'iat', 'jti']);
	expect(proof['htm']).toBe('POST');
	expect(proof['htu']).toBe(cliMintUrl);
	expect(proof['iat']).toBe(2_208_988_800);
	expect(proof['ath']).toBe(
		Buffer.from(
			await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode('access-1')),
		).toString('base64url'),
	);
	expect(proof).not.toHaveProperty('intent');
	expect(decodeProtectedHeader(mint?.headers['dpop'] ?? '')['jwk']).toEqual(
		world.session.key.publicJwk,
	);
	expect(link?.url).toBe(centralCliUrl);
	expect(link?.protocols).toEqual(['switchboard.v1', 'bearer.link-token-1']);
	expect(sentCall(link)).toEqual({ call: 'createOrganizationWorkspace', body: createBody });
	expect(link?.closed).toBe(true);
});

it('after a confirmed step-up it refreshes with the same key, opens a new link and retries once with the same operation', async (): Promise<void> => {
	// Arrange
	const world = await scenario([refusedFactor, created]);
	let confirmations = 0;

	// Act
	const outcome = await runCreateWorkspaceCommand({
		target,
		store: world.store,
		session: world.session,
		body: createBody,
		io: world.io,
		confirmSecondFactor: async () => {
			confirmations += 1;
			return true;
		},
	});

	// Assert
	expect(outcome).toEqual({
		kind: 'answered',
		answer: { result: 'created', workspace: ownWorkspace },
	});
	expect(confirmations).toBe(1);
	expect(world.refreshCalls).toEqual(['refresh-1']);
	expect((await world.store.load())?.refreshToken).toBe('refresh-2');
	const [first, retry] = world.opened;
	expect(world.opened).toHaveLength(2);
	expect(sentCall(retry)).toEqual(sentCall(first));
	expect(retry?.mint.headers['authorization']).not.toBe(first?.mint.headers['authorization']);
	const firstProof = decodeJwt(first?.mint.headers['dpop'] ?? '');
	const retryProof = decodeJwt(retry?.mint.headers['dpop'] ?? '');
	expect(retryProof['jti']).not.toBe(firstProof['jti']);
	expect(retryProof['ath']).not.toBe(firstProof['ath']);
});

/** Sign-in's own answer when it cannot renew a login for the moment. */
const cannotRenewNow: FleetCliIo['fetch'] = async () =>
	Response.json(
		{ error: 'temporarily_unavailable' },
		{ status: 503, headers: { 'retry-after': '5' } },
	);

it('a refresh Sign-in cannot serve after a confirmed step-up ends the command, keeps the login and sends nothing more', async (): Promise<void> => {
	// Arrange
	const world = await scenario([refusedFactor]);
	const saved = await world.store.load();

	// Act
	const refused: unknown = await runCreateWorkspaceCommand({
		target,
		store: world.store,
		session: world.session,
		body: createBody,
		io: { ...world.io, fetch: cannotRenewNow },
		confirmSecondFactor: async () => true,
	}).catch((error: unknown) => error);

	// Assert
	expect(refused).toBeInstanceOf(FleetCliTokenRefusal);
	expect(refused).toMatchObject({ status: 503, error: 'temporarily_unavailable' });
	expect(await world.store.load()).toBe(saved);
	expect(world.opened).toHaveLength(1);
});

it('a cancelled confirmation refreshes nothing and retries nothing', async (): Promise<void> => {
	// Arrange
	const world = await scenario([refusedFactor]);

	// Act
	const outcome = await runCreateWorkspaceCommand({
		target,
		store: world.store,
		session: world.session,
		body: createBody,
		io: world.io,
		confirmSecondFactor: async () => false,
	});

	// Assert
	expect(outcome).toEqual({ kind: 'not-confirmed' });
	expect(world.refreshCalls).toEqual([]);
	expect(world.opened).toHaveLength(1);
});

it.each([
	{
		scripts: [{ kind: 'not-opened' }, { kind: 'not-opened' }] as const,
		links: 2,
		case: 'a link that never opened, twice',
	},
	{ scripts: [{ kind: 'closed' }] as const, links: 1, case: 'a link closed before its answer' },
])(
	'$case is unknown: no further retry and no new operation ID',
	async ({ scripts, links }): Promise<void> => {
		// Arrange
		const world = await scenario(scripts);

		// Act
		const outcome = await runFleetAdminCommand({
			target,
			store: world.store,
			session: world.session,
			request: { call: 'createOrganizationWorkspace', body: createBody },
			io: world.io,
			confirmSecondFactor: async () => true,
		});

		// Assert
		expect(outcome).toEqual({ kind: 'unknown' });
		expect(world.opened).toHaveLength(links);
		expect(world.mints).toHaveLength(links);
		expect(world.refreshCalls).toEqual([]);
	},
);

it('a link that does not open is reported on one more mint, with a fresh proof, and dialled once more', async (): Promise<void> => {
	// Arrange
	const world = await scenario([{ kind: 'not-opened' }, created]);

	// Act
	const outcome = await runFleetAdminCommand({
		target,
		store: world.store,
		session: world.session,
		request: { call: 'createOrganizationWorkspace', body: createBody },
		io: world.io,
		confirmSecondFactor: async () => true,
	});

	// Assert
	expect(outcome).toEqual({
		kind: 'answered',
		answer: { result: 'created', workspace: ownWorkspace },
	});
	expect(world.mints.map((mint) => mint.body)).toEqual(['{}', '{"previousAttempt":"not-opened"}']);
	const [firstProof, retryProof] = world.mints.map((mint) => decodeJwt(mint.headers['dpop'] ?? ''));
	expect(retryProof?.['jti']).not.toBe(firstProof?.['jti']);
	expect(retryProof?.['htu']).toBe(cliMintUrl);
	expect(world.opened.map((link) => link.protocols)).toEqual([
		['switchboard.v1', 'bearer.link-token-1'],
		['switchboard.v1', 'bearer.link-token-2'],
	]);
	expect(sentCall(world.opened[1])).toEqual({
		call: 'createOrganizationWorkspace',
		body: createBody,
	});
});

it.each([
	{ case: 'an extra expiresAt', answer: { token: 't', url: centralCliUrl, expiresAt: 1 } },
	{
		case: 'an extra protocol',
		answer: { token: 't', url: centralCliUrl, protocol: 'switchboard.v1' },
	},
	{ case: 'no token', answer: { url: centralCliUrl } },
])(
	'a mint answer with $case is refused: unknown, nothing dialled',
	async ({ answer: body }): Promise<void> => {
		// Arrange
		const world = await scenario([], () => ({ status: 200, body }));

		// Act
		const outcome = await runFleetAdminCommand({
			target,
			store: world.store,
			session: world.session,
			request: { call: 'createOrganizationWorkspace', body: createBody },
			io: world.io,
			confirmSecondFactor: async () => true,
		});

		// Assert
		expect(outcome).toEqual({ kind: 'unknown' });
		expect(world.mints).toHaveLength(1);
		expect(world.opened).toEqual([]);
	},
);

it.each([401, 403, 429, 503])(
	'a mint refused %i is unknown: nothing dialled and no second mint',
	async (status): Promise<void> => {
		// Arrange
		const world = await scenario([], () => ({ status, body: { error: 'refused' } }));

		// Act
		const outcome = await runFleetAdminCommand({
			target,
			store: world.store,
			session: world.session,
			request: { call: 'createOrganizationWorkspace', body: createBody },
			io: world.io,
			confirmSecondFactor: async () => true,
		});

		// Assert
		expect(outcome).toEqual({ kind: 'unknown' });
		expect(world.mints).toHaveLength(1);
		expect(world.opened).toEqual([]);
	},
);

it.each([
	{
		lookup: answer({ result: 'found', workspace: ownWorkspace }),
		expected: { kind: 'created-earlier', workspace: ownWorkspace },
	},
	{
		lookup: answer({ result: 'found', workspace: { ...ownWorkspace, name: 'other' } }),
		expected: { kind: 'answered', answer: { result: 'refused', reason: { kind: 'nameInUse' } } },
	},
	{
		lookup: answer({ result: 'absent' }),
		expected: { kind: 'answered', answer: { result: 'refused', reason: { kind: 'nameInUse' } } },
	},
])(
	'a create answered nameInUse looks up its own workspace once; found under the same name it was created earlier',
	async ({ lookup, expected }): Promise<void> => {
		// Arrange
		const world = await scenario([nameInUse, lookup]);

		// Act
		const outcome = await runCreateWorkspaceCommand({
			target,
			store: world.store,
			session: world.session,
			body: createBody,
			io: world.io,
			confirmSecondFactor: async () => true,
		});

		// Assert: exactly one create, then exactly one lookup at workspaceId = operationId.
		expect(outcome).toEqual(expected);
		expect(world.opened.map(sentCall)).toEqual([
			{ call: 'createOrganizationWorkspace', body: createBody },
			{ call: 'lookupOrganizationWorkspace', body: { workspaceId: createBody.operationId } },
		]);
	},
);

it.each([
	{ lookup: { kind: 'closed' } as const, case: 'its link closes before the answer' },
	{ lookup: { kind: 'not-opened' } as const, case: 'its link never opens, on the retry either' },
	{
		lookup: answer({ result: 'refused', reason: { kind: 'notPermitted' } }),
		case: 'central refuses it',
	},
])(
	'a create answered nameInUse whose lookup gets no answer because $case is unconfirmed, not a collision',
	async ({ lookup }): Promise<void> => {
		// Arrange
		const world = await scenario(
			lookup.kind === 'not-opened' ? [nameInUse, lookup, lookup] : [nameInUse, lookup],
		);

		// Act
		const outcome = await runCreateWorkspaceCommand({
			target,
			store: world.store,
			session: world.session,
			body: createBody,
			io: world.io,
			confirmSecondFactor: async () => true,
		});

		// Assert: one create and one lookup, and nothing settled the earlier send.
		expect(outcome).toEqual({ kind: 'name-in-use-unconfirmed' });
		expect(world.opened.map((link) => sentCall(link).call)).toEqual(
			lookup.kind === 'not-opened'
				? ['createOrganizationWorkspace', undefined, undefined]
				: ['createOrganizationWorkspace', 'lookupOrganizationWorkspace'],
		);
	},
);

it('after a step-up, the lookup that follows nameInUse uses the refreshed credential', async (): Promise<void> => {
	// Arrange
	const world = await scenario([
		refusedFactor,
		nameInUse,
		answer({ result: 'found', workspace: ownWorkspace }),
	]);

	// Act
	const outcome = await runCreateWorkspaceCommand({
		target,
		store: world.store,
		session: world.session,
		body: createBody,
		io: world.io,
		confirmSecondFactor: async () => true,
	});

	// Assert: the retry and the lookup carry the same refreshed token, never the first one.
	expect(outcome).toEqual({ kind: 'created-earlier', workspace: ownWorkspace });
	expect(world.refreshCalls).toEqual(['refresh-1']);
	const [first, retry, lookup] = world.opened;
	expect(sentCall(lookup).call).toBe('lookupOrganizationWorkspace');
	expect(first?.mint.headers['authorization']).toBe('DPoP access-1');
	expect(retry?.mint.headers['authorization']).not.toBe('DPoP access-1');
	expect(lookup?.mint.headers['authorization']).toBe(retry?.mint.headers['authorization']);
});

it('a create answered conflict is reported as is: no lookup, no retry', async (): Promise<void> => {
	// Arrange
	const world = await scenario([conflict]);

	// Act
	const outcome = await runCreateWorkspaceCommand({
		target,
		store: world.store,
		session: world.session,
		body: createBody,
		io: world.io,
		confirmSecondFactor: async () => true,
	});

	// Assert
	expect(outcome).toEqual({
		kind: 'answered',
		answer: { result: 'refused', reason: { kind: 'conflict' } },
	});
	expect(world.opened).toHaveLength(1);
});

/** The same target as a person's target file holds it, for the real command entry. */
const authTarget: AuthTarget = {
	issuer: target.issuer,
	managementAudience: 'https://portal.example.invalid/management',
	gatewayUrl: 'https://portal.example.invalid',
	ownerCliClientId: 'owner-cli',
	ownerCliRedirectUri: target.ownerCliRedirectUri,
	organizationId: target.organizationId,
	workspaceId: '019a3dce-2000-7000-8000-000000000002',
	tokenCachePath: '/nonexistent/owner-token.json',
	centralAdminAudience: target.centralAdminAudience,
	centralPublicOrigin: target.centralPublicOrigin,
	ownerFleetCliClientId: target.ownerFleetCliClientId,
};

it('a command Sign-in cannot renew the login for keeps it, opens no browser and sends nothing', async (): Promise<void> => {
	// Arrange
	const world = await scenario([]);
	const saved = await world.store.load();
	const lines: string[] = [];
	let browserVisits = 0;

	// Act
	const refused: unknown = await runFleetCommand({
		command: 'fleet-create-workspace',
		target: authTarget,
		options: { 'operation-id': createBody.operationId, name: 'research' },
		environment: {
			io: {
				...world.io,
				fetch: cannotRenewNow,
				browser: async () => {
					browserVisits += 1;
					throw new Error('no browser in this case');
				},
			},
			store: () => world.store,
			confirmSecondFactor: async () => false,
			write: (line) => lines.push(line),
		},
	}).catch((error: unknown) => error);

	// Assert
	expect(refused).toBeInstanceOf(FleetCliTokenRefusal);
	expect(refused).toMatchObject({ status: 503, error: 'temporarily_unavailable' });
	expect(await world.store.load()).toBe(saved);
	expect(browserVisits).toBe(0);
	expect(world.mints).toEqual([]);
	expect(lines).toEqual([]);
});

/** `fleet-create-workspace` through the real command entry: its printed lines and exit code. */
async function createThroughCli(links: readonly LinkScript[]): Promise<{
	readonly exitCode: number;
	readonly lines: readonly string[];
	readonly calls: readonly { readonly call: string; readonly body: unknown }[];
}> {
	const world = await scenario(links);
	const lines: string[] = [];
	const exitCode = await runFleetCommand({
		command: 'fleet-create-workspace',
		target: authTarget,
		options: { 'operation-id': createBody.operationId, name: 'research' },
		environment: {
			io: world.io,
			store: () => world.store,
			confirmSecondFactor: async () => false,
			write: (line) => lines.push(line),
		},
	});
	return { exitCode, lines, calls: world.opened.map(sentCall) };
}

it.each([
	{ lookup: answer({ result: 'absent' }), case: 'finds nothing' },
	{
		lookup: answer({ result: 'found', workspace: { ...ownWorkspace, name: 'another-name' } }),
		case: 'finds another name',
	},
])(
	'the CLI prints the nameInUse words and exits non-zero when its one lookup $case',
	async ({ lookup }): Promise<void> => {
		// Act
		const run = await createThroughCli([nameInUse, lookup]);

		// Assert
		expect(run.lines).toEqual(['A workspace with that name already exists.']);
		expect(run.exitCode).not.toBe(0);
		expect(run.calls.map((call) => call.call)).toEqual([
			'createOrganizationWorkspace',
			'lookupOrganizationWorkspace',
		]);
	},
);

it('the CLI prints the conflict words and exits non-zero, with no lookup', async (): Promise<void> => {
	// Act
	const run = await createThroughCli([conflict]);

	// Assert
	expect(run.lines).toEqual([
		'That request was already used for a different workspace. Try again.',
	]);
	expect(run.exitCode).not.toBe(0);
	expect(run.calls).toHaveLength(1);
});

it('the CLI prints "Workspace created." and exits 0 when its one lookup finds its own workspace', async (): Promise<void> => {
	// Act
	const run = await createThroughCli([
		nameInUse,
		answer({ result: 'found', workspace: ownWorkspace }),
	]);

	// Assert
	expect(run.lines[0]).toBe('Workspace created.');
	expect(JSON.parse(run.lines[1] ?? 'null')).toEqual({ workspace: ownWorkspace });
	expect(run.exitCode).toBe(0);
	expect(run.calls).toHaveLength(2);
});

it('the CLI prints identical-operation retry guidance and exits 1 when the lookup after nameInUse gets no answer', async (): Promise<void> => {
	// Act
	const run = await createThroughCli([nameInUse, { kind: 'closed' }]);

	// Assert
	expect(run.lines).toEqual([
		`Central could not confirm whether this operation already created the workspace. Repeat the command with --operation-id ${createBody.operationId}; it will not run twice.`,
	]);
	expect(run.exitCode).toBe(1);
	expect(run.calls.map((call) => call.call)).toEqual([
		'createOrganizationWorkspace',
		'lookupOrganizationWorkspace',
	]);
});
