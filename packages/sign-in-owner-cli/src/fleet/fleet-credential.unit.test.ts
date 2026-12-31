import { createHash } from 'node:crypto';

import { createPersonProofKey } from '@agent-collaboration/sign-in-core';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { FleetTarget } from '#sign-in-owner-cli/auth-target';
import {
	fleetCliSession,
	FleetCliTokenRefusal,
	refreshFleetCli,
	type FleetCliIo,
} from '#sign-in-owner-cli/fleet/fleet-credential';
import {
	createMemoryProofKeyStore,
	type FleetCliCredential,
	type ProofKeyStore,
} from '#sign-in-owner-cli/fleet/proof-key-store';

// Units stay in this process: the browser is still asked, and no loopback listener opens.
vi.mock('#sign-in-owner-cli/loopback-authorization', () => ({
	authorizeThroughLoopback: async (props: {
		readonly redirectUri: string;
		readonly browser: (url: string) => Promise<void>;
	}) => {
		await props.browser('https://sign-in.example.invalid/sign-in');
		return { code: 'fresh-code', redirectUri: props.redirectUri };
	},
}));

const target: FleetTarget = {
	issuer: 'https://sign-in.example.invalid',
	organizationId: '019a3dce-2000-7000-8000-000000000001',
	ownerCliRedirectUri: 'http://127.0.0.1/callback',
	centralAdminAudience: 'https://central.example.invalid/admin',
	centralPublicOrigin: 'https://central.example.invalid',
	ownerFleetCliClientId: 'owner-fleet-cli',
};
const proofHeaderSchema = z.object({
	jwk: z.strictObject({
		kty: z.literal('EC'),
		crv: z.literal('P-256'),
		x: z.string(),
		y: z.string(),
	}),
});
type ProofJwk = z.infer<typeof proofHeaderSchema>['jwk'];

const base64urlJson = (value: unknown): string =>
	Buffer.from(JSON.stringify(value)).toString('base64url');

/** RFC 7638: the required members, in this order. */
const jwkThumbprint = ({ crv, kty, x, y }: ProofJwk): string =>
	createHash('sha256').update(JSON.stringify({ crv, kty, x, y })).digest('base64url');

/** What the token endpoint does with one call: grant a rotated credential, or something else. */
type TokenAnswer = 'grant' | (() => Promise<Response>);

interface SavedLogin {
	readonly props: {
		readonly target: FleetTarget;
		readonly store: ProofKeyStore;
		readonly io: FleetCliIo;
	};
	readonly saved: FleetCliCredential;
	/** The grant each call presented, and whether the saved key signed its proof. */
	readonly calls: { readonly presented: string | null; readonly savedKey: boolean }[];
	readonly browserVisits: () => number;
}

/** A Mac whose login is already saved, against a token endpoint that gives `answers` in order. */
async function savedLogin(answers: readonly TokenAnswer[]): Promise<SavedLogin> {
	const { crypto } = globalThis;
	const store = createMemoryProofKeyStore(crypto);
	const saved = { key: await createPersonProofKey(crypto), refreshToken: 'saved-refresh' };
	await store.save(saved);
	const calls: SavedLogin['calls'] = [];
	let visits = 0;
	let ids = 0;
	const io: FleetCliIo = {
		crypto,
		now: () => 2_208_988_800_000,
		nextId: () => {
			ids += 1;
			return `019a3dce-2000-7000-8000-${ids.toString(16).padStart(12, '0')}`;
		},
		browser: async () => {
			visits += 1;
		},
		postJson: async () => {
			throw new Error('no mint in this case');
		},
		openPersonLink: async () => {
			throw new Error('no person link in this case');
		},
		async fetch(input, init) {
			expect(String(input)).toBe('https://sign-in.example.invalid/api/auth/oauth2/token');
			const form = z.instanceof(URLSearchParams).parse(init?.body);
			const [header = ''] = (new Headers(init?.headers).get('dpop') ?? '').split('.');
			const { jwk } = proofHeaderSchema.parse(
				JSON.parse(Buffer.from(header, 'base64url').toString('utf8')),
			);
			const answer = answers[calls.length];
			calls.push({
				presented: form.get('refresh_token') ?? form.get('code'),
				savedKey: jwkThumbprint(jwk) === jwkThumbprint(saved.key.publicJwk),
			});
			if (answer === undefined) throw new Error('unexpected token call');
			if (answer !== 'grant') return answer();
			const claims = {
				token_profile: 'person-fleet',
				aud: target.centralAdminAudience,
				client_id: target.ownerFleetCliClientId,
				cnf: { jkt: jwkThumbprint(jwk) },
			};
			return Response.json({
				access_token: `${base64urlJson({ alg: 'none' })}.${base64urlJson(claims)}.`,
				token_type: 'DPoP',
				refresh_token: `granted-refresh-${String(calls.length)}`,
			});
		},
	};
	return { props: { target, store, io }, saved, calls, browserVisits: () => visits };
}

const refusal =
	(status: number, error: string): TokenAnswer =>
	async () =>
		Response.json({ error }, { status, headers: { 'retry-after': '5' } });

const kept = [
	{ status: 503, error: 'temporarily_unavailable' },
	{ status: 500, error: 'server_error' },
	{ status: 429, error: 'temporarily_unavailable' },
	{ status: 401, error: 'invalid_token' },
	{ status: 400, error: 'invalid_dpop_proof' },
	{ status: 400, error: 'invalid_client' },
	{ status: 400, error: 'invalid_request' },
	// Only a 400 is the issuer's own word on the grant.
	{ status: 503, error: 'invalid_grant' },
].map((expected) => ({ ...expected, answer: refusal(expected.status, expected.error) }));
const unreadable = {
	status: 502,
	error: 'unavailable',
	answer: async () => new Response('<html>Bad gateway</html>', { status: 502 }),
};

it.each(
	[...kept, unreadable].flatMap((refused) => [
		{ ...refused, command: 'refreshFleetCli', run: refreshFleetCli },
		{ ...refused, command: 'fleetCliSession', run: fleetCliSession },
	]),
)(
	'$command keeps the saved login through $status $error, and the next run uses it',
	async ({ status, error, answer, run }) => {
		const login = await savedLogin([answer, 'grant']);

		const refused: unknown = await run(login.props).catch((reason: unknown) => reason);

		expect(refused).toBeInstanceOf(FleetCliTokenRefusal);
		expect(refused).toMatchObject({ status, error });
		expect(await login.props.store.load()).toBe(login.saved);

		const session = await run(login.props);

		expect(session?.key).toBe(login.saved.key);
		expect(await login.props.store.load()).toEqual({
			key: login.saved.key,
			refreshToken: 'granted-refresh-2',
		});
		expect(login.calls).toEqual([
			{ presented: 'saved-refresh', savedKey: true },
			{ presented: 'saved-refresh', savedKey: true },
		]);
		expect(login.browserVisits()).toBe(0);
	},
);

it('keeps the saved login when the token endpoint cannot be reached', async () => {
	const unreachable = new TypeError('fetch failed');
	const login = await savedLogin([
		async () => {
			throw unreachable;
		},
		'grant',
	]);

	await expect(refreshFleetCli(login.props)).rejects.toBe(unreachable);

	expect(await login.props.store.load()).toBe(login.saved);
	expect((await refreshFleetCli(login.props))?.key).toBe(login.saved.key);
});

it('removes a saved login the issuer has ended', async () => {
	const login = await savedLogin([refusal(400, 'invalid_grant')]);

	expect(await refreshFleetCli(login.props)).toBeNull();

	expect(await login.props.store.load()).toBeNull();
	expect(login.browserVisits()).toBe(0);
});

it('signs in again, with a new key, once the issuer has ended the saved login', async () => {
	const login = await savedLogin([refusal(400, 'invalid_grant'), 'grant']);

	const session = await fleetCliSession(login.props);

	expect(login.browserVisits()).toBe(1);
	expect(login.calls).toEqual([
		{ presented: 'saved-refresh', savedKey: true },
		{ presented: 'fresh-code', savedKey: false },
	]);
	expect(await login.props.store.load()).toEqual({
		key: session.key,
		refreshToken: 'granted-refresh-2',
	});
});
