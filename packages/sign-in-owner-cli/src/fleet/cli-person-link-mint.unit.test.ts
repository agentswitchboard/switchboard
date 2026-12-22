import { bindPersonProofCrypto, createPersonProofKey } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import type { FleetTarget } from '#sign-in-owner-cli/auth-target';
import { openCliPersonLink } from '#sign-in-owner-cli/fleet/cli-person-link-mint';
import type { FleetCliIo } from '#sign-in-owner-cli/fleet/fleet-credential';

const target: FleetTarget = {
	issuer: 'https://sign-in.example.invalid',
	organizationId: '019a3dce-2000-7000-8000-000000000001',
	ownerCliRedirectUri: 'http://127.0.0.1/callback',
	centralAdminAudience: 'https://central.example.invalid/admin',
	centralPublicOrigin: 'https://central.example.invalid',
	ownerFleetCliClientId: 'owner-fleet-cli',
};
const centralCliPath = `/v1/organizations/${target.organizationId}/ws/cli`;
const centralCliUrl = `wss://central.example.invalid${centralCliPath}`;

/**
 * Sign-in's CLI mint answers `url` with a token for every mint; central never opens a link. Each
 * mint body and each dialled URL is recorded.
 */
async function mintAnswering(url: string): Promise<{
	readonly io: FleetCliIo;
	readonly session: {
		readonly accessToken: string;
		readonly key: Awaited<ReturnType<typeof createPersonProofKey>>;
	};
	readonly mints: string[];
	readonly dials: string[];
}> {
	const mints: string[] = [];
	const dials: string[] = [];
	let ids = 0;
	const io: FleetCliIo = {
		crypto: bindPersonProofCrypto(globalThis.crypto),
		now: () => 2_208_988_800_000,
		nextId: () => {
			ids += 1;
			return `019a3dce-2000-7000-8000-${ids.toString(16).padStart(12, '0')}`;
		},
		browser: async () => {
			throw new Error('no browser in this case');
		},
		fetch: async () => {
			throw new Error('no fetch in this case');
		},
		postJson: async (_route, init) => {
			mints.push(init.body);
			return { status: 200, body: { token: `link-token-${String(mints.length)}`, url } };
		},
		openPersonLink: async (link) => {
			dials.push(link.url);
			return { kind: 'not-opened' };
		},
	};
	return {
		io,
		session: {
			accessToken: 'access-1',
			key: await createPersonProofKey(bindPersonProofCrypto(globalThis.crypto)),
		},
		mints,
		dials,
	};
}

it.each([
	{ case: 'a foreign host', url: `wss://attacker.example.invalid${centralCliPath}` },
	{ case: 'cleartext ws on the public host', url: `ws://central.example.invalid${centralCliPath}` },
	{
		case: "another organization's path",
		url: 'wss://central.example.invalid/v1/organizations/019a3dce-2000-7000-8000-0000000000ff/ws/cli',
	},
	{
		case: 'the web surface',
		url: `wss://central.example.invalid${centralCliPath.slice(0, -3)}web`,
	},
	{ case: 'an extra query', url: `${centralCliUrl}?token=leak` },
	{ case: 'an empty query', url: `${centralCliUrl}?` },
	{ case: 'a fragment', url: `${centralCliUrl}#x` },
	{ case: 'credentials', url: `wss://user:pass@central.example.invalid${centralCliPath}` },
	{ case: 'another port', url: `wss://central.example.invalid:8443${centralCliPath}` },
])(
	'a mint answering $case is not opened: 0 dials and no previousAttempt retry',
	async ({ url }): Promise<void> => {
		// Arrange: sign-in answers a token with a URL that is not central's own CLI route.
		const world = await mintAnswering(url);

		// Act
		const connection = await openCliPersonLink({
			target,
			session: world.session,
			io: world.io,
		});

		// Assert: the token never left the CLI, and no recovery mint was sent.
		expect(connection).toEqual({ kind: 'not-opened' });
		expect(world.dials).toEqual([]);
		expect(world.mints).toEqual(['{}']);
	},
);

it("dials central's own CLI route, and after a link that did not open mints once more saying so", async (): Promise<void> => {
	// Arrange
	const world = await mintAnswering(centralCliUrl);

	// Act
	const connection = await openCliPersonLink({ target, session: world.session, io: world.io });

	// Assert: the control case, so the refusals above are the URL check and nothing else.
	expect(connection).toEqual({ kind: 'not-opened' });
	expect(world.dials).toEqual([centralCliUrl, centralCliUrl]);
	expect(world.mints).toEqual(['{}', '{"previousAttempt":"not-opened"}']);
});

it.each([
	{
		case: 'a loopback http central dials loopback ws',
		centralPublicOrigin: 'http://127.0.0.1:8787',
		url: `ws://127.0.0.1:8787${centralCliPath}`,
		dialled: true,
		mints: 2,
	},
	{
		case: 'a public http central has no WebSocket origin to dial, so nothing is minted',
		centralPublicOrigin: 'http://central.example.invalid',
		url: `ws://central.example.invalid${centralCliPath}`,
		dialled: false,
		mints: 0,
	},
	{
		case: 'a loopback https central refuses cleartext ws',
		centralPublicOrigin: 'https://127.0.0.1:8787',
		url: `ws://127.0.0.1:8787${centralCliPath}`,
		dialled: false,
		mints: 1,
	},
])('$case', async ({ centralPublicOrigin, url, dialled, mints }): Promise<void> => {
	// Arrange
	const world = await mintAnswering(url);

	// Act
	await openCliPersonLink({
		target: { ...target, centralPublicOrigin },
		session: world.session,
		io: world.io,
	});

	// Assert
	expect(world.dials.length > 0).toBe(dialled);
	expect(world.mints).toHaveLength(mints);
});
