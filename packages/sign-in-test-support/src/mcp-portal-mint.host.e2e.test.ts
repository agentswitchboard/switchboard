import {
	mcpPortalTokenAnswerSchema,
	mcpPortalTokenPath,
	mcpConnectGrantPath,
	mcpSessionTokenPath,
	oauthClient,
	personLinkTokenPath,
	signPersonLinkTokenProof,
} from '@agent-collaboration/sign-in-core';
import { createMemoryProofKeyStore, signInFleetCli } from '@agent-collaboration/sign-in-owner-cli';
import {
	createMcpConnectGrantTokenVerifier,
	createMcpPortalCallerTokenVerifier,
} from '@agent-collaboration/tool-access/contracts';
import { eq } from 'drizzle-orm';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	mcpPersonMintFamilies,
	mcpSessionMintFamily,
} from '#sign-in-test-support/fuzz/request-families/mcp-portal-mint';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	sendExactly,
	type MintAnswer,
} from '#sign-in-test-support/test-fixtures/direct-person-link';
import {
	setupFleetCli,
	type FleetFixture,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import {
	setupMachineSessionMint,
	type EnrolledMachine,
	type MachineSessionMintFixture,
} from '#sign-in-test-support/test-fixtures/machine-session-mint';
import {
	browserMint,
	mintPortalCaller,
	mintConnectGrant,
} from '#sign-in-test-support/test-fixtures/mcp-portal-mint';
import { peoplePost } from '#sign-in-test-support/test-fixtures/people-browser-login';
import { webSignInCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';

useControlledSignInClock();
let fixture: FleetFixture;
const workspaceId = '01940000-0000-7000-8000-000000000002';
beforeAll(async () => {
	fixture = await setupFleetCli();
	fixture.harness.centralProvisioning.replyWith('provisioned');
});
afterAll(async () => {
	await fixture?.harness.close();
});

function expectPortalHeader(token: string): void {
	const header = decodeProtectedHeader(token);
	expect(Object.keys(header).toSorted()).toEqual(['alg', 'kid', 'typ']);
	expect(header.typ).toBe('at+jwt');
	expect(header.alg).toBe('EdDSA');
	expect(typeof header.kid === 'string' && header.kid.length > 0).toBe(true);
}

it('verifies both signers at live JWKS with exact scope, expiry and fresh grant IDs', async () => {
	const { issuer, organizationId } = fixture.target;
	const options = { issuer, jwksUrl: new URL('/api/auth/jwks', issuer), now: fixture.io.now };
	const portal = await mintPortalCaller(fixture, workspaceId);
	expect(portal.portalUrl).toBe(`https://portal-test.invalid/workspaces/${workspaceId}/mcp`);
	expectPortalHeader(portal.token);
	const portalCheck = createMcpPortalCallerTokenVerifier(options);
	const verified = await portalCheck.verify(portal.token, { workspaceId });
	if (verified.kind !== 'verified' || verified.proof.caller.kind !== 'person')
		throw new Error('Missing person proof');
	expect(verified.proof.organizationId).toBe(organizationId);
	expect(verified.proof.expiresAt).toBe(portal.expiresAt);
	expect(portal.expiresAt - Number(decodeJwt(portal.token).iat)).toBe(300);
	const scoped = await mintConnectGrant(fixture, workspaceId);
	expectPortalHeader(scoped.grantToken);
	const org = await mintConnectGrant(fixture);
	expect(scoped.jti).not.toBe(org.jti);
	const grants = createMcpConnectGrantTokenVerifier(options);
	expect(await grants.verify(scoped.grantToken, { organizationId, workspaceId })).toMatchObject({
		kind: 'verified',
		proof: {
			personId: verified.proof.caller.person_id,
			jti: scoped.jti,
			expiresAt: scoped.expiresAt,
		},
	});
	expect(scoped.expiresAt - Number(decodeJwt(scoped.grantToken).iat)).toBe(60);
	expect((await grants.verify(org.grantToken, { organizationId })).kind).toBe('verified');
	expect((await portalCheck.verify(scoped.grantToken, { workspaceId })).kind).toBe('refused');
	expect((await grants.verify(portal.token, { organizationId, workspaceId })).kind).toBe('refused');
});

it('binds CLI DPoP to the route and refuses cross-org mint even for a member of both', async () => {
	const { issuer, organizationId } = fixture.target;
	const session = await signInFleetCli({
		target: fixture.target,
		store: createMemoryProofKeyStore(webSignInCrypto),
		io: fixture.io,
	});
	const send = async (path: string): Promise<MintAnswer> => {
		const url = new URL(path, issuer);
		const proof = await signPersonLinkTokenProof(webSignInCrypto, {
			key: session.key,
			htu: url.toString(),
			jti: fixture.io.nextId(),
			issuedAtSeconds: Math.floor(fixture.io.now() / 1000),
			accessToken: session.accessToken,
		});
		return sendExactly({
			url,
			method: 'POST',
			body: '{}',
			headers: {
				'content-type': 'application/json',
				authorization: `DPoP ${session.accessToken}`,
				dpop: proof,
			},
		});
	};
	const accepted = await send(mcpPortalTokenPath({ organizationId, workspaceId }));
	expect(accepted.status).toBe(200);
	const token = mcpPortalTokenAnswerSchema.parse(accepted.body).token;
	expect(
		(
			await createMcpPortalCallerTokenVerifier({
				issuer,
				jwksUrl: new URL('/api/auth/jwks', issuer),
				now: fixture.io.now,
			}).verify(token, { workspaceId })
		).kind,
	).toBe('verified');
	expect((await send(mcpConnectGrantPath(organizationId))).status).toBe(401);
	const created = await peoplePost(
		fixture.harness,
		'create',
		{ name: 'Second organization', slug: `second-${fixture.io.nextId().slice(-12)}` },
		fixture.cookie,
	);
	expect(created.status).toBe(200);
	const other = z.object({ id: z.uuidv7() }).parse(await created.json()).id;
	await fixture.harness.settleDeferredWork();
	const path = mcpPortalTokenPath({ organizationId: other, workspaceId });
	const before = fixture.harness.centralProvisioning.arrivals.length;
	const refused = await send(path);
	expect(refused.status).toBe(403);
	expect(refused.body).toEqual({ error: 'organization-refused' });
	expect(fixture.harness.centralProvisioning.arrivals).toHaveLength(before);
	expect((await browserMint(fixture, path, '{}')).status).toBe(200);
});

it('refuses malformed mint requests without releasing credentials', async () => {
	const { issuer, organizationId } = fixture.target;
	await Promise.all(
		mcpPersonMintFamilies.map(async (family) => {
			// Node's listener rejects >1024 bytes before the handler. See sign-in-node-host-person-link-mint.integration.test.ts.
			if (fixture.harness.signInHost === 'cloudflare') {
				const path = family.generate(organizationId, workspaceId, issuer, 'non-post').pathname;
				expect((await browserMint(fixture, path, ' '.repeat(1025))).status).toBe(413);
			}
			await Promise.all(
				family.variants.map(async (variant) => {
					const sample = family.generate(organizationId, workspaceId, issuer, variant);
					const answer = await sendExactly({
						url: new URL(sample.pathname, issuer),
						method: sample.init.method,
						body: sample.init.method === 'GET' ? null : sample.init.body,
						headers: Object.fromEntries(sample.init.headers),
					});
					// workerd delivers Upgrade: websocket requests as GET, including a POST on the wire.
					const expected =
						variant === 'upgrade' && fixture.harness.signInHost === 'cloudflare'
							? { status: 405, error: 'method-not-allowed' }
							: sample;
					expect(answer.status, variant).toBe(expected.status);
					expect(answer.body).toEqual({ error: expected.error });
					if (expected.status === 405) expect(answer.headers.get('allow')).toBe('POST');
				}),
			);
		}),
	);
});

it('does not offer the machine session mint on a deployment without machine login', async () => {
	const { issuer, organizationId } = fixture.target;
	const answer = await sendExactly({
		url: new URL(mcpSessionTokenPath({ organizationId, workspaceId }), issuer),
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: 'Bearer any' },
		body: '{}',
	});
	expect(answer.status).toBe(404);
	expect(answer.body).toEqual({ error: 'not-found' });
	expect(answer.headers.get('cache-control')).toBe('no-store');
});

describe('the machine session mint', () => {
	let machines: MachineSessionMintFixture;
	beforeAll(async () => {
		machines = await setupMachineSessionMint();
	});
	beforeEach(() => machines.decideWith({ kind: 'grant', lifetimeSeconds: 3600 }));
	afterAll(async () => {
		await machines?.harness.close();
	});

	function expectPrivate(answer: MintAnswer): void {
		expect(answer.headers.get('cache-control')).toBe('no-store');
		expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
	}
	function expectRefusal(answer: MintAnswer, status: number, error: string): void {
		expect(answer.body).toEqual({ error });
		expect(answer.status).toBe(status);
		expectPrivate(answer);
		expect(answer.headers.get('retry-after')).toBe(status === 503 ? '5' : null);
	}
	/** A fresh minute for every per-minute count, on both hosts' injected clocks. */
	const nextMinute = (): Promise<void> => machines.advanceClock(61);

	it('gives an enrolled machine a token live JWKS verifies for that session, run and workspace', async () => {
		const { issuer } = machines.harness;
		const { organizationId } = machines;
		const machine = await machines.enroll();
		const answer = await machines.mint(machine, { workspaceId });
		expect(answer.status).toBe(200);
		expectPrivate(answer);
		const { token, expiresAt, portalUrl } = mcpPortalTokenAnswerSchema.parse(answer.body);
		expect(portalUrl).toBe(`https://portal-test.invalid/workspaces/${workspaceId}/mcp`);
		expectPortalHeader(token);
		expect(expiresAt - Number(decodeJwt(token).iat)).toBe(300);
		const verifier = createMcpPortalCallerTokenVerifier({
			issuer,
			jwksUrl: new URL('/api/auth/jwks', issuer),
			now: machines.now,
		});
		expect(await verifier.verify(token, { workspaceId })).toEqual({
			kind: 'verified',
			proof: {
				organizationId,
				workspaceId,
				expiresAt,
				caller: {
					kind: 'machine_session',
					machine_id: machine.machineId,
					central_session_id: machines.session.centralSessionId,
					router_run_id: machines.session.routerRunId,
				},
			},
		});
		// A connector token is no machine token: it cannot mint the next one.
		expectRefusal(
			await machines.mint({ ...machine, accessToken: token }, { workspaceId }),
			401,
			'machine-token-invalid',
		);
	});

	it('refuses every malformed request before central hears of it', async () => {
		const { organizationId, harness } = machines;
		const before = machines.decisions();
		await Promise.all(
			mcpSessionMintFamily.variants.map(async (variant) => {
				const sample = mcpSessionMintFamily.generate(
					organizationId,
					workspaceId,
					harness.issuer,
					variant,
				);
				const answer = await sendExactly({
					url: new URL(sample.pathname, harness.issuer),
					method: sample.init.method,
					body: sample.init.method === 'GET' ? null : sample.init.body,
					headers: Object.fromEntries(sample.init.headers),
				});
				// workerd delivers Upgrade: websocket requests as GET, including a POST on the wire.
				const expected =
					variant === 'upgrade' && harness.signInHost === 'cloudflare'
						? { status: 405, error: 'method-not-allowed' }
						: sample;
				expect(answer.status, variant).toBe(expected.status);
				expect(answer.body, variant).toEqual({ error: expected.error });
				expectPrivate(answer);
				if (expected.status === 405) expect(answer.headers.get('allow')).toBe('POST');
			}),
		);
		expect(machines.decisions()).toBe(before);
	});

	it('refuses an oversized or malformed body beside a valid machine token', async () => {
		const machine = await machines.enroll();
		const before = machines.decisions();
		const send = (body: string): Promise<MintAnswer> =>
			sendExactly({
				url: new URL(
					mcpSessionTokenPath({ organizationId: machines.organizationId, workspaceId }),
					machines.harness.issuer,
				),
				method: 'POST',
				headers: {
					authorization: `Bearer ${machine.accessToken}`,
					'content-type': 'application/json',
				},
				body,
			});
		expectRefusal(await send('{'), 400, 'invalid-request');
		// Node's listener refuses >1024 bytes before the route. See sign-in-http-listener.integration.test.ts.
		if (machines.harness.signInHost === 'cloudflare')
			expectRefusal(await send(' '.repeat(1025)), 413, 'request-too-large');
		expect(machines.decisions()).toBe(before);
		// The control: the same machine with the body it should send.
		expect((await send(JSON.stringify(machines.session))).status).toBe(200);
	});

	it('refuses a valid machine token sent beside another credential, or for another organization', async () => {
		const machine = await machines.enroll();
		const before = machines.decisions();
		const refusedWith = async (
			headers: Readonly<Record<string, string>>,
			status: number,
			error: string,
		): Promise<void> =>
			expectRefusal(await machines.mint(machine, { workspaceId, headers }), status, error);
		await refusedWith({ cookie: 'better-auth.session_token=x' }, 401, 'credential-ambiguous');
		await refusedWith({ dpop: 'proof' }, 401, 'credential-ambiguous');
		await refusedWith({ origin: machines.harness.issuer }, 403, 'browser-context-refused');
		const bearer = `Bearer ${machine.accessToken}`;
		await refusedWith({ authorization: `${bearer}, ${bearer}` }, 401, 'machine-token-invalid');
		expectRefusal(
			await machines.mint(machine, { workspaceId, organizationId: workspaceId }),
			403,
			'organization-refused',
		);
		if (machines.harness.signInHost === 'cloudflare') {
			// The harness relay folds repeated lines, so these two go to workerd itself. Node's own
			// listener is driven the same way in sign-in-node-host-tokio-pair.integration.test.ts.
			const workerd = await machines.harness.miniflare.ready;
			const sendLines = (authorization: readonly string[]): Promise<MintAnswer> =>
				sendExactly({
					url: new URL(
						mcpSessionTokenPath({ organizationId: machines.organizationId, workspaceId }),
						workerd,
					),
					method: 'POST',
					headers: { authorization, 'content-type': 'application/json' },
					body: JSON.stringify(machines.session),
				});
			expectRefusal(await sendLines([bearer, bearer]), 401, 'machine-token-invalid');
			expect(machines.decisions()).toBe(before);
			expect((await sendLines([bearer])).status).toBe(200);
			return;
		}
		expect(machines.decisions()).toBe(before);
		expect((await machines.mint(machine, { workspaceId })).status).toBe(200);
	});

	async function clientDisabled(machine: EnrolledMachine): Promise<unknown> {
		return machines.harness.database
			.select({ disabled: oauthClient.disabled })
			.from(oauthClient)
			.where(eq(oauthClient.clientId, machine.enrollmentId));
	}

	it('gives a revoked machine nothing while its access token still runs, and ends its client', async () => {
		const machine = await machines.enroll();
		expect(await clientDisabled(machine)).toEqual([{ disabled: false }]);
		machines.decideWith({ kind: 'refuse', reason: 'enrollmentNotActive' });
		expectRefusal(await machines.mint(machine, { workspaceId }), 403, 'enrollment-refused');
		expect(await clientDisabled(machine)).toEqual([{ disabled: true }]);
	});

	it('never outlives the grant or the machine token, and refuses an ended one', async () => {
		const machine = await machines.enroll();
		machines.decideWith({ kind: 'grant', lifetimeSeconds: 90 });
		const short = mcpPortalTokenAnswerSchema.parse(
			(await machines.mint(machine, { workspaceId })).body,
		);
		expect(short.expiresAt - Number(decodeJwt(short.token).iat)).toBe(90);
		machines.decideWith({ kind: 'grant', lifetimeSeconds: 3600 });
		await machines.advanceClock(3600 - 120);
		const last = mcpPortalTokenAnswerSchema.parse(
			(await machines.mint(machine, { workspaceId })).body,
		);
		expect(last.expiresAt).toBe(Number(decodeJwt(machine.accessToken).exp));
		await machines.advanceClock(120);
		expectRefusal(await machines.mint(machine, { workspaceId }), 401, 'machine-token-invalid');
	});

	it('says when to retry while central cannot decide, and keeps the machine enrolled', async () => {
		const machine = await machines.enroll();
		machines.decideWith({ kind: 'unavailable' });
		expectRefusal(await machines.mint(machine, { workspaceId }), 503, 'authorization-unavailable');
		expect(await clientDisabled(machine)).toEqual([{ disabled: false }]);
		machines.decideWith({ kind: 'grant', lifetimeSeconds: 3600 });
		expect((await machines.mint(machine, { workspaceId })).status).toBe(200);
	});

	it('counts each machine alone behind one address, and an unproven caller by that address', async () => {
		const { harness, organizationId } = machines;
		await harness.useControlledPersonLinkTokenWindow();
		const [macA, macB] = [await machines.enroll(), await machines.enroll()];
		await nextMinute();
		const minted = (machine: EnrolledMachine): Promise<MintAnswer> =>
			machines.mint(machine, { workspaceId });
		const statuses = (answers: readonly MintAnswer[]): readonly number[] => [
			...new Set(answers.map((answer) => answer.status)),
		];
		// The person's own mint from the same address, on the same Cloudflare binding.
		const personMint = async (): Promise<number> =>
			(
				await harness.auth(personLinkTokenPath({ organizationId, client: 'web' }), {
					method: 'POST',
					headers: {
						origin: harness.issuer,
						'sec-fetch-site': 'same-origin',
						'content-type': 'application/json',
					},
					body: '{}',
				})
			).status;
		const address = harness.browserAddress();

		expect(statuses(await Promise.all(Array.from({ length: 30 }, () => minted(macA))))).toEqual([
			200,
		]);
		const before = machines.decisions();
		const limited = await minted(macA);
		expect(limited.status).toBe(429);
		expect(limited.body).toEqual({ error: 'rate-limited' });
		expectPrivate(limited);
		expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
		expect(machines.decisions()).toBe(before);
		expect((await minted(macB)).status).toBe(200);
		expect(await personMint()).toBe(200);

		const unproven = { ...macA, accessToken: 'not-a-machine-token' };
		const guesses = await Promise.all(Array.from({ length: 30 }, () => minted(unproven)));
		expect(statuses(guesses)).toEqual([401]);
		expect((await minted(unproven)).status).toBe(429);
		// The guessing address is stopped; a proven machine and the person behind it are not.
		expect((await minted(macB)).status).toBe(200);
		expect(await personMint()).toBe(200);
		expect(harness.lastForwardedClientAddress()).toBe(address);

		await nextMinute();
		expect((await minted(macA)).status).toBe(200);
	});

	it('fails closed, saying when to retry, once the counter is gone', async () => {
		const machine = await machines.enroll();
		const before = machines.decisions();
		await machines.harness.makeLimiterUnavailable();
		expectRefusal(await machines.mint(machine, { workspaceId }), 503, 'sign-in-unavailable');
		expect(machines.decisions()).toBe(before);
	});
});
