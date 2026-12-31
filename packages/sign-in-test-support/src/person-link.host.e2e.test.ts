import {
	callPersonLink,
	organizationAuthorizationRevisions,
	personLinkSubprotocols,
	personLinkTokenClaimsSchema,
	verification,
	type PersonLinkCallOutcome,
	type PersonLinkSocket,
} from '@agent-collaboration/sign-in-core';
import {
	createMemoryProofKeyStore,
	FleetCliTokenRefusal,
	refreshFleetCli,
	signInFleetCli,
	type FleetCliSession,
} from '@agent-collaboration/sign-in-owner-cli';
import { eq, lt } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	otherOrigin,
	personLinkCliMintFamily,
	personLinkTuiGatewayMintFamily,
	personLinkWebMintFamily,
	type GeneratedMintRefusal,
} from '#sign-in-test-support/fuzz/request-families/person-link-mint';
import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import { jointSelected } from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	centralUpgradeAnswer,
	dialCentralPersonLink,
	mintCliToken,
	mintedToken,
	mintTuiGatewayToken,
	mintWebToken,
	sendExactly,
	type MintAnswer,
} from '#sign-in-test-support/test-fixtures/direct-person-link';
import {
	publicKeys,
	setupFleetCli,
	setupJointFleetCli,
	type FleetFixture,
	type JointFleetFixture,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';
import { checkPersonLinkToken } from '#sign-in-test-support/test-fixtures/person-link-token-check';
import { webSignInCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';

useControlledSignInClock();
useCentralProcessTeardown();

/*
 * Sign-in's person-link mints (spec section 4, H3, F1). Sign-in serves no WebSocket: a
 * client posts to its surface's mint and dials central's own route with the answered token.
 * The first suite proves the mints against a stand-in central that only provisions; the B2e
 * suite covers web and CLI links against real central on this run's pairing.
 */

/**
 * What a mint carrying `Upgrade: websocket` meets. Node's host sees the POST and refuses the
 * Upgrade (403). workerd hands a Worker any request carrying `Upgrade: websocket` as a GET, whatever
 * its method (probed against this harness's Miniflare: a raw POST with that header arrives as
 * `GET`), so the sign-in Worker refuses it as a non-POST (405). Either way nothing is read or minted.
 */
const upgradeRefusal =
	process.env.SIGN_IN_TEST_HOST === 'node'
		? { status: 403, error: 'upgrade-refused' }
		: { status: 405, error: 'method-not-allowed' };

/** Every mint answer is private to its caller: never cached, sniffed or shared cross-origin. */
function expectPrivateAnswer(answer: MintAnswer): void {
	expect(answer.headers.get('cache-control')).toBe('no-store');
	expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
	expect([...answer.headers.keys()].filter((name) => name.startsWith('access-control-'))).toEqual(
		[],
	);
}

/** The exact claim names central's `PersonLinkClaims` decodes, for a session with a confirmed factor. */
const confirmedClaimNames = [
	'aud',
	'authorization_snapshot_at_ms',
	'authorization_snapshot_valid_until_ms',
	'authorization_subject_id',
	'exp',
	'iat',
	'iss',
	'jti',
	'organization_id',
	'organization_revision',
	'permission_policy_digest',
	'permissions',
	'person_revision',
	'second_factor_at',
	'second_factor_method',
	'session_expires_at_ms',
	'sid',
	'sub',
	'token_profile',
].toSorted();

/** Sends one generated refusal to the issuer with exactly its header lines. */
function sendGenerated(issuer: string, generated: GeneratedMintRefusal): Promise<MintAnswer> {
	return sendExactly({
		url: new URL(generated.pathname, issuer),
		method: generated.init.method,
		headers: Object.fromEntries(generated.init.headers),
		body: generated.init.method === 'GET' ? null : generated.init.body,
	});
}

async function expectMintRefusals(
	fixture: FleetFixture,
	generated: readonly GeneratedMintRefusal[],
): Promise<void> {
	const arrivals = fixture.harness.centralProvisioning.arrivals.length;
	for (const request of generated) {
		const answer = await sendGenerated(fixture.target.issuer, request);
		const expected = request.init.headers.has('upgrade')
			? upgradeRefusal
			: { status: request.status, error: request.error };
		expect({ status: answer.status, body: answer.body }, request.pathname).toEqual({
			status: expected.status,
			body: { error: expected.error },
		});
		expectPrivateAnswer(answer);
		if (expected.status === 405) expect(answer.headers.get('allow')).toBe('POST');
	}
	expect(fixture.harness.centralProvisioning.arrivals).toHaveLength(arrivals);
}

describe('person-link mints, with a stand-in central that only provisions', () => {
	let fixture: FleetFixture;
	let session: FleetCliSession;
	const issuer = (): string => fixture.target.issuer;
	const organizationId = (): string => fixture.target.organizationId;

	beforeAll(async () => {
		fixture = await setupFleetCli();
		// Each authorized mint first passes the organization's fleet-call guard; this peer stamps
		// the organization on use, so the guard lets the mint go on.
		fixture.harness.centralProvisioning.replyWith('provisioned');
		session = await signInFleetCli({
			target: fixture.target,
			store: createMemoryProofKeyStore(webSignInCrypto),
			io: fixture.io,
		});
	});
	afterAll(async () => {
		await fixture?.harness.close();
	});

	it("web: the owner's session mints exactly { token, url }: a 60 s web token central would admit and central's /ws/web", async (): Promise<void> => {
		const answer = await mintWebToken({
			issuer: issuer(),
			organizationId: organizationId(),
			cookie: fixture.cookie,
		});
		expect(answer.status).toBe(200);
		expectPrivateAnswer(answer);
		expect(Object.keys(z.record(z.string(), z.unknown()).parse(answer.body)).toSorted()).toEqual([
			'token',
			'url',
		]);
		const { token, url } = mintedToken(answer);
		expect(url).toBe(`wss://central.example.invalid/v1/organizations/${organizationId()}/ws/web`);
		const checked = await checkPersonLinkToken({
			token,
			client: 'web',
			organizationId: organizationId(),
			issuer: issuer(),
			audience: fixture.harness.centralWebLinkAudience,
			keys: await publicKeys(fixture.harness),
			now: fixture.io.now(),
		});
		if (checked.kind !== 'accepted') throw new Error(`Central would refuse: ${checked.reason}`);
		expect(Object.keys(checked.claims).toSorted()).toEqual(confirmedClaimNames);
		expect(checked.claims).toMatchObject({
			iss: issuer(),
			aud: fixture.harness.centralWebLinkAudience,
			token_profile: 'person-ws-web',
			organization_id: organizationId(),
		});
		expect(Number(checked.claims.exp) - Number(checked.claims.iat)).toBe(60);
		expect(
			Number(checked.claims.authorization_snapshot_valid_until_ms) -
				Number(checked.claims.authorization_snapshot_at_ms),
		).toBe(3_600_000);
		const permissions = z.array(z.string()).parse(checked.claims.permissions);
		expect(permissions).toContain('approval:decide');
		expect(permissions).toContain('organization:repairWork');
		expect(permissions).toHaveLength(14);
		expect(permissions).toEqual([...new Set(permissions)].toSorted());
	});

	it("CLI: the owner CLI's DPoP credential mints a CLI token for central's /ws/cli; a replayed proof and a proof for another URL are 401 proof-refused", async (): Promise<void> => {
		const first = await mintCliToken({
			issuer: issuer(),
			organizationId: organizationId(),
			session,
			nowMilliseconds: fixture.io.now(),
			nextId: fixture.io.nextId,
		});
		expect(first.status).toBe(200);
		expectPrivateAnswer(first);
		const { token, url } = mintedToken(first);
		expect(url).toBe(`wss://central.example.invalid/v1/organizations/${organizationId()}/ws/cli`);
		const checked = await checkPersonLinkToken({
			token,
			client: 'cli',
			organizationId: organizationId(),
			issuer: issuer(),
			audience: fixture.harness.centralCliLinkAudience,
			keys: await publicKeys(fixture.harness),
			now: fixture.io.now(),
		});
		expect(checked).toMatchObject({ kind: 'accepted', claims: { token_profile: 'person-ws-cli' } });
		// The same proof again, and a proof signed for another URL.
		const replayed = await mintCliToken({
			issuer: issuer(),
			organizationId: organizationId(),
			session,
			nowMilliseconds: fixture.io.now(),
			nextId: fixture.io.nextId,
			proof: first.proof,
		});
		const elsewhere = await mintCliToken({
			issuer: issuer(),
			organizationId: organizationId(),
			session,
			nowMilliseconds: fixture.io.now(),
			nextId: fixture.io.nextId,
			htu: new URL(
				`/api/fleet/organizations/${organizationId()}/ws/web-token`,
				issuer(),
			).toString(),
		});
		for (const refused of [replayed, elsewhere]) {
			expect({ status: refused.status, body: refused.body }).toEqual({
				status: 401,
				body: { error: 'proof-refused' },
			});
			expectPrivateAnswer(refused);
		}
	});

	it('refuses each mint request family variant before anything is read, guarded or minted', async (): Promise<void> => {
		const generated = [
			...personLinkWebMintFamily.variants.map((variant) =>
				personLinkWebMintFamily.generate(organizationId(), issuer(), variant),
			),
			...personLinkCliMintFamily.variants.map((variant) =>
				personLinkCliMintFamily.generate(organizationId(), issuer(), variant),
			),
		];
		await expectMintRefusals(fixture, generated);
	});

	it('refuses a non-member with 403 and an unknown session with 401', async (): Promise<void> => {
		const nonMember = await mintWebToken({
			issuer: issuer(),
			organizationId: fixture.io.nextId(),
			cookie: fixture.cookie,
		});
		const noSession = await mintWebToken({
			issuer: issuer(),
			organizationId: organizationId(),
			cookie: 'better-auth.session_token=not-a-session',
		});
		expect([nonMember, noSession].map(({ status, body }) => ({ status, body }))).toEqual([
			{ status: 403, body: { error: 'organization-refused' } },
			{ status: 401, body: { error: 'session-required' } },
		]);
	});

	it('mints an empty permission list for an organization member', async (): Promise<void> => {
		const invitation = await peoplePost(
			fixture.harness,
			'invite-member',
			{ organizationId: organizationId(), email: 'member@example.invalid', role: 'member' },
			fixture.cookie,
		);
		expect(invitation.status).toBe(200);
		const invitationId = z.object({ id: z.uuidv7() }).parse(await invitation.json()).id;
		await signInConfirmedPeopleBrowser({
			harness: fixture.harness,
			email: 'member@example.invalid',
		});
		expect((await peoplePost(fixture.harness, 'accept-invitation', { invitationId })).status).toBe(
			200,
		);
		const answer = await mintWebToken({
			issuer: issuer(),
			organizationId: organizationId(),
			cookie: fixture.harness.cookie(),
		});
		const checked = await checkPersonLinkToken({
			token: mintedToken(answer).token,
			client: 'web',
			organizationId: organizationId(),
			issuer: issuer(),
			audience: fixture.harness.centralWebLinkAudience,
			keys: await publicKeys(fixture.harness),
			now: fixture.io.now(),
		});
		if (checked.kind !== 'accepted') throw new Error(`Central would refuse: ${checked.reason}`);
		expect(checked.claims.permissions).toEqual([]);
	});
});

describe('TUI gateway person links', () => {
	let fixture: FleetFixture;
	let session: FleetCliSession;
	const targetMachineId = '019a3dce-2000-7000-8000-0000000000ab';
	beforeAll(async () => {
		fixture = await setupFleetCli();
		fixture.harness.centralProvisioning.replyWith('provisioned');
		session = await signInFleetCli({
			target: fixture.target,
			store: createMemoryProofKeyStore(webSignInCrypto),
			io: fixture.io,
		});
	});
	afterAll(async () => {
		await fixture?.harness.close();
	});
	function credential(): Parameters<typeof mintCliToken>[0] {
		return {
			issuer: fixture.target.issuer,
			organizationId: fixture.target.organizationId,
			session,
			nowMilliseconds: fixture.io.now(),
			nextId: fixture.io.nextId,
		};
	}
	async function checkGatewayAnswer(answer: MintAnswer): Promise<void> {
		const { issuer, organizationId } = fixture.target;
		expect(answer.status).toBe(200);
		expectPrivateAnswer(answer);
		expect(Object.keys(z.record(z.string(), z.unknown()).parse(answer.body)).toSorted()).toEqual([
			'token',
			'url',
		]);
		const { token, url } = mintedToken(answer);
		expect(url).toBe(`wss://central.example.invalid/v1/organizations/${organizationId}/ws/cli`);
		const checked = await checkPersonLinkToken({
			token,
			client: 'tui-gateway',
			expectedTargetMachineId: targetMachineId,
			organizationId,
			issuer,
			audience: fixture.harness.centralCliLinkAudience,
			keys: await publicKeys(fixture.harness),
			now: fixture.io.now(),
		});
		if (checked.kind !== 'accepted') throw new Error(`Invalid gateway token: ${checked.reason}`);
		expect(Object.keys(checked.claims).toSorted()).toEqual(
			[...confirmedClaimNames, 'target_machine_id'].toSorted(),
		);
		expect(checked.claims).toMatchObject({
			token_profile: 'person-ws-tui-gateway',
			target_machine_id: targetMachineId,
		});
		expect(Number(checked.claims.exp) - Number(checked.claims.iat)).toBe(60);
		expect(
			Number(checked.claims.authorization_snapshot_valid_until_ms) -
				Number(checked.claims.authorization_snapshot_at_ms),
		).toBe(300_000);
		// Check the exported decoder separately against the signed payload and two invalid projections.
		const { target_machine_id: _target, ...unpinned } = checked.claims;
		expect(personLinkTokenClaimsSchema.safeParse(checked.claims).success).toBe(true);
		expect(personLinkTokenClaimsSchema.safeParse(unpinned).success).toBe(false);
		expect(
			personLinkTokenClaimsSchema.safeParse({ ...checked.claims, token_profile: 'person-ws-cli' })
				.success,
		).toBe(false);
	}
	it('rejects every gateway refusal variant without running the guard, then delivers a pending revision on a valid mint', async (): Promise<void> => {
		const { issuer, organizationId } = fixture.target;
		const peer = fixture.harness.centralProvisioning;
		await fixture.harness.settleDeferredWork();
		// Make the guard observable even when the stamp is current.
		await fixture.harness.database
			.update(organizationAuthorizationRevisions)
			.set({ acknowledgedRevision: 0, acknowledgedAt: null })
			.where(eq(organizationAuthorizationRevisions.id, organizationId));
		const before = peer.pushes.length;
		await expectMintRefusals(
			fixture,
			personLinkTuiGatewayMintFamily.variants.map((variant) =>
				personLinkTuiGatewayMintFamily.generate(organizationId, issuer, variant),
			),
		);
		const first = await mintTuiGatewayToken({ ...credential(), targetMachineId });
		await checkGatewayAnswer(first);
		expect(peer.pushes.slice(before)).toContainEqual(
			expect.objectContaining({ kind: 'organization', organizationId }),
		);
		const replay = await mintTuiGatewayToken({
			...credential(),
			targetMachineId,
			proof: first.proof,
		});
		expect({ status: replay.status, body: replay.body }).toEqual({
			status: 401,
			body: { error: 'proof-refused' },
		});
		expectPrivateAnswer(replay);
	});
	it('refuses fresh proofs for the opposite mint path in both directions', async (): Promise<void> => {
		const base = credential();
		const path = `${base.issuer}/api/fleet/organizations/${base.organizationId}/ws`;
		for (const answer of [
			await mintTuiGatewayToken({ ...base, targetMachineId, htu: `${path}/cli-token` }),
			await mintCliToken({ ...base, htu: `${path}/tui-gateway-token` }),
		]) {
			expect({ status: answer.status, body: answer.body }).toEqual({
				status: 401,
				body: { error: 'proof-refused' },
			});
			expectPrivateAnswer(answer);
		}
	});
	it('keeps targetMachineId off both existing mint routes', async (): Promise<void> => {
		const body = { targetMachineId };
		for (const answer of [
			await mintWebToken({ ...fixture.target, cookie: fixture.cookie, body }),
			await mintCliToken({ ...credential(), body }),
		]) {
			expect({ status: answer.status, body: answer.body }).toEqual({
				status: 400,
				body: { error: 'invalid-request' },
			});
			expectPrivateAnswer(answer);
		}
	});
	it('recovers a forgotten organization after an unopened link and retains the target', async (): Promise<void> => {
		const base = { ...credential(), targetMachineId };
		// The fixture created the organization before the peer accepted setup statements.
		const provisioned = await peoplePost(
			fixture.harness,
			'retry-provisioning',
			{ organizationId: base.organizationId },
			fixture.cookie,
		);
		expect(provisioned.status).toBe(200);
		await fixture.harness.settleDeferredWork();

		await checkGatewayAnswer(await mintTuiGatewayToken(base));
		const peer = fixture.harness.centralProvisioning;
		peer.resetPeerState();
		const sends = peer.sends.length;
		const reads = peer.digestReads.length;
		await checkGatewayAnswer(await mintTuiGatewayToken({ ...base, previousAttempt: 'not-opened' }));
		expect(peer.digestReads.slice(reads)).toContain(base.organizationId);
		expect(peer.sends).toHaveLength(sends + 1);
	});
});

it('refuses refresh and both mints when the organization still has the previous policy digest', async (): Promise<void> => {
	const fixture = await setupFleetCli();
	try {
		const store = createMemoryProofKeyStore(webSignInCrypto);
		const cli = await signInFleetCli({ target: fixture.target, store, io: fixture.io });
		const saved = await store.load();
		expect(saved).not.toBeNull();
		await fixture.harness.database
			.update(organizationAuthorizationRevisions)
			.set({
				// The digest on active organization fences created by 79d4b4a.
				permissionPolicyDigest: '2d31b5d72716e64e255d8858c231f593155289fb03ed354c4b762890667a3c22',
			})
			.where(eq(organizationAuthorizationRevisions.id, fixture.target.organizationId));
		const web = await mintWebToken({
			issuer: fixture.target.issuer,
			organizationId: fixture.target.organizationId,
			cookie: fixture.cookie,
		});
		const cliAnswer = await mintCliToken({
			issuer: fixture.target.issuer,
			organizationId: fixture.target.organizationId,
			session: cli,
			nowMilliseconds: fixture.io.now(),
			nextId: fixture.io.nextId,
		});
		const refusal = { status: 503, body: { error: 'authorization-unavailable' } };
		expect([web, cliAnswer].map(({ status, body }) => ({ status, body }))).toEqual([
			refusal,
			refusal,
		]);
		const refreshReplies: Response[] = [];
		const refreshRefused: unknown = await refreshFleetCli({
			target: fixture.target,
			store,
			io: {
				...fixture.io,
				async fetch(input, init): Promise<Response> {
					const response = await fixture.io.fetch(input, init);
					refreshReplies.push(response.clone());
					return response;
				},
			},
		}).catch((error: unknown) => error);
		expect(refreshRefused).toBeInstanceOf(FleetCliTokenRefusal);
		expect(refreshRefused).toMatchObject({ status: 503, error: 'temporarily_unavailable' });
		expect(await store.load()).toBe(saved);
		expect(refreshReplies).toHaveLength(1);
		const response = refreshReplies[0];
		if (response === undefined) throw new Error('Refresh did not reach Sign-in');
		// A deployment fault, so the saved login is still good: never the refusal that ends it.
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
	} finally {
		await fixture.harness.close();
	}
});

it('refuses a used CLI mint proof replayed in its last accepted second, after the store cleans expired markers', async (): Promise<void> => {
	const fixture = await setupFleetCli();
	fixture.harness.centralProvisioning.replyWith('provisioned');
	try {
		const session = await signInFleetCli({
			target: fixture.target,
			store: createMemoryProofKeyStore(webSignInCrypto),
			io: fixture.io,
		});
		// Signed 10 s before now, so its last accepted second still falls inside the token's lifetime.
		const proofIssuedAt = Math.floor(fixture.io.now() / 1000) - 10;
		const first = await mintCliToken({
			issuer: fixture.target.issuer,
			organizationId: fixture.target.organizationId,
			session,
			nowMilliseconds: proofIssuedAt * 1000,
			nextId: fixture.io.nextId,
		});
		expect(first.status).toBe(200);
		// Better Auth's default maximum proof age is 300 s; it accepts through the whole second
		// iat + 300. Move a few hundred milliseconds into that last accepted second.
		const lastAcceptedInstant = (proofIssuedAt + 300) * 1000 + 300;
		await fixture.setTime(lastAcceptedInstant);
		// The store's own verification cleanup: every row whose expiresAt is before now, by millisecond.
		await fixture.harness.database
			.delete(verification)
			.where(lt(verification.expiresAt, new Date(lastAcceptedInstant)));
		const replayed = await mintCliToken({
			issuer: fixture.target.issuer,
			organizationId: fixture.target.organizationId,
			session,
			nowMilliseconds: lastAcceptedInstant,
			nextId: fixture.io.nextId,
			proof: first.proof,
		});
		expect({ status: replayed.status, body: replayed.body }).toEqual({
			status: 401,
			body: { error: 'proof-refused' },
		});
	} finally {
		await fixture.harness.close();
	}
});

it('F1: a CLI credential mints neither CLI nor gateway tokens at another organization the person administers', async (): Promise<void> => {
	// Arrange: the CLI token names organization A; the owner then creates organization B, where
	// the same person holds a live owner membership.
	const fixture = await setupFleetCli();
	fixture.harness.centralProvisioning.replyWith('provisioned');
	try {
		const session = await signInFleetCli({
			target: fixture.target,
			store: createMemoryProofKeyStore(webSignInCrypto),
			io: fixture.io,
		});
		const secondOrganizationId = await createSecondOrganization(fixture);
		const peerArrivalsBefore = fixture.harness.centralProvisioning.arrivals.length;
		// Act: a valid token and a fresh proof for B's own mint URL.
		const refused = await mintCliToken({
			issuer: fixture.target.issuer,
			organizationId: secondOrganizationId,
			session,
			nowMilliseconds: fixture.io.now(),
			nextId: fixture.io.nextId,
		});
		const gateway = await mintTuiGatewayToken({
			issuer: fixture.target.issuer,
			organizationId: secondOrganizationId,
			session,
			nowMilliseconds: fixture.io.now(),
			nextId: fixture.io.nextId,
			targetMachineId: fixture.io.nextId(),
		});
		expect({ status: gateway.status, body: gateway.body }).toEqual({
			status: 403,
			body: { error: 'organization-refused' },
		});
		expectPrivateAnswer(gateway);
		const peerArrivalsAfterRefusal = fixture.harness.centralProvisioning.arrivals.length;
		// Control: the person's own browser session mints at B, through the guard.
		const browserAtSecond = await mintWebToken({
			issuer: fixture.target.issuer,
			organizationId: secondOrganizationId,
			cookie: fixture.cookie,
		});
		// Assert: refused with nothing sent to central; that a refused mint never reaches the guard
		// or the signer is the route and guarded-mint unit tests' proof.
		expect({ status: refused.status, body: refused.body }).toEqual({
			status: 403,
			body: { error: 'organization-refused' },
		});
		expect(peerArrivalsAfterRefusal).toBe(peerArrivalsBefore);
		expect(browserAtSecond.status).toBe(200);
	} finally {
		await fixture.harness.close();
	}
});

/** The owner creates a second organization, where they hold a live owner membership. */
async function createSecondOrganization(fixture: FleetFixture): Promise<string> {
	const created = await peoplePost(
		fixture.harness,
		'create',
		{ name: 'Second organization', slug: `second-${fixture.io.nextId().slice(-12)}` },
		fixture.cookie,
	);
	expect(created.status).toBe(200);
	const id = z.object({ id: z.uuidv7() }).parse(await created.json()).id;
	await fixture.harness.settleDeferredWork();
	return id;
}

/** One call central answers on a link, or how it refused or closed. */
async function listOnce(
	socket: PersonLinkSocket,
	organizationId: string,
	nextId: () => string,
): Promise<PersonLinkCallOutcome<'listOrganizationWorkspaces'>> {
	return callPersonLink({
		socket,
		call: 'listOrganizationWorkspaces',
		correlationId: nextId(),
		organizationId,
		body: { operationId: nextId(), after: null, limit: 100 },
	});
}

/** One approval call on a link: central's own call names, sent as the link frame carries them. */
async function approvalCall(props: {
	readonly socket: PersonLinkSocket;
	readonly organizationId: string;
	readonly call: 'listPersonApprovals' | 'readPersonApproval' | 'decidePersonApproval';
	readonly body: unknown;
	readonly correlationId: string;
}): Promise<string> {
	props.socket.send(
		JSON.stringify({
			kind: 'callCentral',
			correlationId: props.correlationId,
			request: { call: props.call, envelope: { target: props.organizationId, body: props.body } },
		}),
	);
	const event = await props.socket.next();
	if (event.kind === 'closed') return `closed:${String(event.code)}`;
	const reply = z
		.looseObject({
			kind: z.literal('centralCallReply'),
			correlationId: z.literal(props.correlationId),
			result: z.discriminatedUnion('kind', [
				z.looseObject({ kind: z.literal('answered') }),
				z.looseObject({ kind: z.literal('refused'), reason: z.looseObject({ kind: z.string() }) }),
			]),
		})
		.parse(JSON.parse(event.text));
	return reply.result.kind === 'answered' ? 'answered' : `refused:${reply.result.reason.kind}`;
}

const connectSource = (csp: string | null): string | undefined =>
	csp
		?.split(';')
		.map((directive) => directive.trim())
		.find((directive) => directive.startsWith('connect-src '));

describe.runIf(jointSelected)('person links direct to real central (B2e)', () => {
	async function withJoint(
		run: (fixture: JointFleetFixture, session: FleetCliSession) => Promise<void>,
	): Promise<void> {
		const fixture = await setupJointFleetCli();
		try {
			const session = await signInFleetCli({
				target: fixture.target,
				store: createMemoryProofKeyStore(webSignInCrypto),
				io: fixture.io,
			});
			await run(fixture, session);
		} finally {
			await fixture.joint.close();
		}
	}
	const web = (fixture: JointFleetFixture, organizationId?: string): Promise<MintAnswer> =>
		mintWebToken({
			issuer: fixture.target.issuer,
			organizationId: organizationId ?? fixture.target.organizationId,
			cookie: fixture.cookie,
		});
	const cli = (
		fixture: JointFleetFixture,
		session: FleetCliSession,
		organizationId?: string,
	): Promise<MintAnswer> =>
		mintCliToken({
			issuer: fixture.target.issuer,
			organizationId: organizationId ?? fixture.target.organizationId,
			session,
			nowMilliseconds: fixture.io.now(),
			nextId: fixture.io.nextId,
		});

	it("web and CLI: each mint's token opens central's own route directly and a call is answered; central echoes only switchboard.v1, refuses a replayed token 401, the other surface's token 401 and a wrong Origin 403", async (): Promise<void> => {
		await withJoint(async (fixture, session) => {
			const { joint, target, io } = fixture;
			const origin = new URL(target.issuer).origin;
			const passagesBefore = joint.publicLink.passages.length;
			// Act 1: a call on each surface's own link.
			const webToken = mintedToken(await web(fixture));
			const cliToken = mintedToken(await cli(fixture, session));
			const answers: unknown[] = [];
			for (const [minted, dialOrigin] of [
				[webToken, origin],
				[cliToken, null],
			] as const) {
				const link = await dialCentralPersonLink({ ...minted, origin: dialOrigin });
				if (link.kind !== 'open') throw new Error('Central did not open the link');
				answers.push(await listOnce(link.socket, target.organizationId, io.nextId));
				link.close();
			}
			// Act 2: each spent token again, raw, so central's status is read.
			const replays = [
				await centralUpgradeAnswer({
					url: webToken.url,
					origin,
					protocols: personLinkSubprotocols(webToken.token),
				}),
				await centralUpgradeAnswer({
					url: cliToken.url,
					origin: null,
					protocols: personLinkSubprotocols(cliToken.token),
				}),
			];
			// Act 3: fresh tokens on the other surface's route and from the wrong Origin, then on
			// their own route.
			const freshWeb = mintedToken(await web(fixture));
			const freshCli = mintedToken(await cli(fixture, session));
			const webUrlForCli = freshCli.url.replace(/\/ws\/cli$/u, '/ws/web');
			const cliUrlForWeb = freshWeb.url.replace(/\/ws\/web$/u, '/ws/cli');
			const refusals = {
				webTokenOnCli: await centralUpgradeAnswer({
					url: cliUrlForWeb,
					origin: null,
					protocols: personLinkSubprotocols(freshWeb.token),
				}),
				cliTokenOnWeb: await centralUpgradeAnswer({
					url: webUrlForCli,
					origin,
					protocols: personLinkSubprotocols(freshCli.token),
				}),
				webFromOtherOrigin: await centralUpgradeAnswer({
					url: freshWeb.url,
					origin: otherOrigin(target.issuer),
					protocols: personLinkSubprotocols(freshWeb.token),
				}),
				cliWithOrigin: await centralUpgradeAnswer({
					url: freshCli.url,
					origin,
					protocols: personLinkSubprotocols(freshCli.token),
				}),
			};
			const ownRoute = {
				web: await centralUpgradeAnswer({
					url: freshWeb.url,
					origin,
					protocols: personLinkSubprotocols(freshWeb.token),
				}),
				cli: await centralUpgradeAnswer({
					url: freshCli.url,
					origin: null,
					protocols: personLinkSubprotocols(freshCli.token),
				}),
			};
			// Assert: central answered both calls on its own routes.
			const answered = { kind: 'answered', answer: { workspaces: [], next: null } };
			expect(answers).toEqual([answered, answered]);
			expect(webToken.url).toBe(
				`${joint.publicLink.webSocketOrigin}/v1/organizations/${target.organizationId}/ws/web`,
			);
			expect(cliToken.url).toBe(
				`${joint.publicLink.webSocketOrigin}/v1/organizations/${target.organizationId}/ws/cli`,
			);
			const opened = joint.publicLink.passages.slice(passagesBefore, passagesBefore + 2);
			expect(
				opened.map(({ route, origins, subprotocols, status }) => ({
					route,
					origins,
					subprotocols,
					status,
				})),
			).toEqual([
				{
					route: 'web',
					origins: [origin],
					subprotocols: ['switchboard.v1', 'bearer.<token>'],
					status: 101,
				},
				{
					route: 'cli',
					origins: [],
					subprotocols: ['switchboard.v1', 'bearer.<token>'],
					status: 101,
				},
			]);
			expect(opened.map(({ bearerClaims }) => bearerClaims)).toMatchObject([
				{ token_profile: 'person-ws-web', aud: fixture.harness.centralWebLinkAudience },
				{ token_profile: 'person-ws-cli', aud: fixture.harness.centralCliLinkAudience },
			]);
			// A spent token is refused with an empty 401: each token opens one link.
			expect(replays).toEqual([
				{ status: 401, subprotocol: null, bodyLength: 0 },
				{ status: 401, subprotocol: null, bodyLength: 0 },
			]);
			// H2: one surface's token never opens the other's route; the route's Origin rule first.
			expect(refusals).toEqual({
				webTokenOnCli: { status: 401, subprotocol: null, bodyLength: 0 },
				cliTokenOnWeb: { status: 401, subprotocol: null, bodyLength: 0 },
				webFromOtherOrigin: { status: 403, subprotocol: null, bodyLength: 0 },
				cliWithOrigin: { status: 403, subprotocol: null, bodyLength: 0 },
			});
			// Neither refusal spent the token: each still opens its own route once, and the 101 names
			// only the protocol, never the bearer.
			expect(ownRoute).toEqual({
				web: { status: 101, subprotocol: 'switchboard.v1', bodyLength: 0 },
				cli: { status: 101, subprotocol: 'switchboard.v1', bodyLength: 0 },
			});
		});
	});

	it('approvals: both /ws/web and /ws/cli pass list, read and decide to the organization; none is refused notPermitted', async (): Promise<void> => {
		await withJoint(async (fixture, session) => {
			const { target, io } = fixture;
			const results: Record<string, readonly string[]> = {};
			for (const [route, minted, origin] of [
				['web', mintedToken(await web(fixture)), new URL(target.issuer).origin],
				['cli', mintedToken(await cli(fixture, session)), null],
			] as const) {
				const link = await dialCentralPersonLink({ ...minted, origin });
				if (link.kind !== 'open') throw new Error(`Central did not open ${route}`);
				const calls = [
					['listPersonApprovals', { filter: 'waiting' }],
					['readPersonApproval', { requestId: io.nextId() }],
					[
						'decidePersonApproval',
						{
							requestId: io.nextId(),
							operationId: io.nextId(),
							answer: { kind: 'approval', optionId: 1 },
						},
					],
				] as const;
				const outcomes: string[] = [];
				for (const [call, body] of calls)
					outcomes.push(
						await approvalCall({
							socket: link.socket,
							organizationId: target.organizationId,
							call,
							body,
							correlationId: io.nextId(),
						}),
					);
				link.close();
				results[route] = outcomes;
			}
			// A read or decision of an unknown request is answered by the organization (notVisible),
			// never refused by the client-type policy.
			expect(results).toEqual({
				web: ['answered', 'answered', 'answered'],
				cli: ['answered', 'answered', 'answered'],
			});
		});
	});

	it("revocation: the owner's native sign-out reaches central as a person floor, and central closes the owner's open link with its own close code", async (): Promise<void> => {
		await withJoint(async (fixture) => {
			const { joint, target, io, harness } = fixture;
			const link = await dialCentralPersonLink({
				...mintedToken(await web(fixture)),
				origin: new URL(target.issuer).origin,
			});
			if (link.kind !== 'open') throw new Error('Central did not open the link');
			expect(await listOnce(link.socket, target.organizationId, io.nextId)).toMatchObject({
				kind: 'answered',
			});
			// Act: native sign-out moves the owner's fence; the hint's drain pushes it to central.
			const signOut = await harness.auth('/__auth-proof/authorization-fence', {
				method: 'POST',
				headers: { 'content-type': 'application/json', cookie: fixture.cookie },
				body: JSON.stringify({ kind: 'native', path: 'sign-out', body: {} }),
			});
			expect(signOut.status).toBe(200);
			const pushesBefore = joint.link.events.length;
			expect(
				(await harness.auth('/__auth-proof/authorization-drain', { method: 'POST' })).status,
			).toBe(200);
			expect(
				joint.link.events
					.slice(pushesBefore)
					.filter((event) => event.path === '/internal/organization-authorization-revisions')
					.map((event) => event.kind === 'forwarded' && event.status),
			).toContain(200);
			// workerd notices a lapse on the next input, so the next call is what central refuses.
			const after = await listOnce(link.socket, target.organizationId, io.nextId);
			const code = await link.closed;
			// Assert: central ended the link with PersonLinkCloseCode::Reconnect (codex-router
			// eea376f60 crates/central-link-protocol/src/link_close.rs:39), read from the close itself.
			expect({ after, code }).toEqual({ after: { kind: 'reconnect', code: 4104 }, code: 4104 });
		});
	});

	it('H3: each refused mint answers its own status privately and reaches nothing: no private-link call, no token and no dial', async (): Promise<void> => {
		await withJoint(async (fixture, session) => {
			const { joint, target } = fixture;
			const origin = new URL(target.issuer).origin;
			// A first mint of each kind, so the guard's own calls are behind us.
			expect((await web(fixture)).status).toBe(200);
			expect((await cli(fixture, session)).status).toBe(200);
			const eventsBefore = joint.link.events.length;
			const passagesBefore = joint.publicLink.passages.length;
			const base = {
				issuer: target.issuer,
				organizationId: target.organizationId,
				cookie: fixture.cookie,
			};
			const cliBase = {
				issuer: target.issuer,
				organizationId: target.organizationId,
				session,
				nowMilliseconds: fixture.io.now(),
				nextId: fixture.io.nextId,
			};
			const cases: readonly (readonly [string, Promise<MintAnswer>, number, string])[] = [
				[
					'web: another Origin',
					mintWebToken({ ...base, headers: { origin: otherOrigin(origin) } }),
					403,
					'origin-refused',
				],
				[
					'web: no Origin',
					mintWebToken({ ...base, headers: { origin: null } }),
					403,
					'origin-refused',
				],
				[
					'web: Origin twice',
					mintWebToken({ ...base, headers: { origin: [origin, origin] } }),
					403,
					'origin-refused',
				],
				[
					'web: Origin null',
					mintWebToken({ ...base, headers: { origin: 'null' } }),
					403,
					'origin-refused',
				],
				[
					'web: cross-site fetch',
					mintWebToken({ ...base, headers: { 'sec-fetch-site': 'cross-site' } }),
					403,
					'origin-refused',
				],
				[
					'web: same-site fetch',
					mintWebToken({ ...base, headers: { 'sec-fetch-site': 'same-site' } }),
					403,
					'origin-refused',
				],
				[
					'web: form body',
					mintWebToken({
						...base,
						headers: { 'content-type': 'application/x-www-form-urlencoded' },
					}),
					415,
					'content-type-refused',
				],
				[
					'web: text body',
					mintWebToken({ ...base, headers: { 'content-type': 'text/plain' } }),
					415,
					'content-type-refused',
				],
				[
					'web: Authorization',
					mintWebToken({ ...base, headers: { authorization: `DPoP ${session.accessToken}` } }),
					401,
					'credential-ambiguous',
				],
				[
					'web: DPoP',
					mintWebToken({ ...base, headers: { dpop: 'a-proof' } }),
					401,
					'credential-ambiguous',
				],
				[
					'web: Upgrade',
					mintWebToken({ ...base, headers: { upgrade: 'websocket' } }),
					upgradeRefusal.status,
					upgradeRefusal.error,
				],
				[
					'cli: Cookie',
					mintCliToken({ ...cliBase, headers: { cookie: fixture.cookie } }),
					401,
					'credential-ambiguous',
				],
				[
					'cli: Origin',
					mintCliToken({ ...cliBase, headers: { origin } }),
					403,
					'browser-context-refused',
				],
				[
					'cli: Sec-Fetch-Site',
					mintCliToken({ ...cliBase, headers: { 'sec-fetch-site': 'same-origin' } }),
					403,
					'browser-context-refused',
				],
				[
					'cli: Sec-Fetch-Mode',
					mintCliToken({ ...cliBase, headers: { 'sec-fetch-mode': 'cors' } }),
					403,
					'browser-context-refused',
				],
				[
					'cli: Upgrade',
					mintCliToken({ ...cliBase, headers: { upgrade: 'websocket' } }),
					upgradeRefusal.status,
					upgradeRefusal.error,
				],
			];
			const seen: Record<string, unknown> = {};
			const expected: Record<string, unknown> = {};
			for (const [name, pending, status, error] of cases) {
				const answer = await pending;
				expectPrivateAnswer(answer);
				seen[name] = { status: answer.status, body: answer.body };
				expected[name] = { status, body: { error } };
			}
			expect(seen).toEqual(expected);
			expect(joint.link.events.slice(eventsBefore)).toEqual([]);
			expect(joint.publicLink.passages.slice(passagesBefore)).toEqual([]);
		});
	});

	it('rate limit: both mints share one bucket per address, 30 per 60 s on the controlled clock; the 31st is 429 with nothing minted, and the next window mints again', async (): Promise<void> => {
		await withJoint(async (fixture, session) => {
			const { joint, target, harness } = fixture;
			// Cloudflare's own binding counts in wall-clock windows; this swaps only the mint bucket's
			// counter for one on the injected clock (Node's real counter already uses it).
			await harness.useControlledPersonLinkTokenWindow();
			const origin = new URL(target.issuer).origin;
			// Cheap refusals count as requests too: 15 on each route from the same address.
			const counted: number[] = [];
			for (let index = 0; index < 15; index += 1) {
				counted.push(
					(
						await mintWebToken({
							issuer: target.issuer,
							organizationId: target.organizationId,
							cookie: fixture.cookie,
							headers: { origin: null },
						})
					).status,
				);
				counted.push(
					(
						await mintCliToken({
							issuer: target.issuer,
							organizationId: target.organizationId,
							session,
							nowMilliseconds: fixture.io.now(),
							nextId: fixture.io.nextId,
							headers: { origin },
						})
					).status,
				);
			}
			const eventsBefore = joint.link.events.length;
			const limitedWeb = await web(fixture);
			const limitedCli = await cli(fixture, session);
			const eventsWhileLimited = joint.link.events.slice(eventsBefore);
			await fixture.setTime(fixture.io.now() + 60_000);
			const nextWindow = await web(fixture);
			// Assert
			expect(counted).toEqual(Array.from({ length: 30 }, () => 403));
			for (const limited of [limitedWeb, limitedCli]) {
				expect({ status: limited.status, body: limited.body }).toEqual({
					status: 429,
					body: { error: 'rate-limited' },
				});
				expect(limited.headers.get('cache-control')).toBe('no-store');
				expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
			}
			expect(eventsWhileLimited).toEqual([]);
			expect(nextWindow.status).toBe(200);
		});
	});

	it("C3 CSP: the admin page lets its island connect only to central's exact person-link origin; a page that dials nothing names only itself", async (): Promise<void> => {
		await withJoint(async (fixture) => {
			const { joint, harness } = fixture;
			const page = async (pathname: string): Promise<string | undefined> => {
				const response = await harness.auth(pathname, {
					headers: { 'sec-fetch-mode': 'navigate', accept: 'text/html' },
				});
				expect(response.status).toBe(200);
				return connectSource(response.headers.get('content-security-policy'));
			};
			expect(await page('/organization-admin')).toBe(
				`connect-src 'self' ${joint.publicLink.webSocketOrigin}`,
			);
			expect(await page('/owner-ready')).toBe("connect-src 'self'");
		});
	});

	it('sign-in serves no WebSocket: upgrades to the retired person and machine link paths, and to a mint, get ordinary HTTP refusals', async (): Promise<void> => {
		await withJoint(async (fixture) => {
			const { target } = fixture;
			const minted = mintedToken(await web(fixture));
			const origin = new URL(target.issuer).origin;
			const answers = {
				personLink: await centralUpgradeAnswer({
					url: new URL(`/api/fleet/person-link/${target.organizationId}`, target.issuer).toString(),
					origin,
					protocols: personLinkSubprotocols(minted.token),
					headers: { cookie: fixture.cookie },
				}),
				machineLink: await centralUpgradeAnswer({
					url: new URL(`/api/fleet/link/${target.organizationId}`, target.issuer).toString(),
					origin: null,
					protocols: null,
					headers: { authorization: 'Bearer fixture-only-machine-token' },
				}),
				mint: await centralUpgradeAnswer({
					url: new URL(
						`/api/fleet/organizations/${target.organizationId}/ws/web-token`,
						target.issuer,
					).toString(),
					origin,
					protocols: personLinkSubprotocols(minted.token),
					headers: { cookie: fixture.cookie },
				}),
			};
			expect(Object.values(answers).map(({ status }) => status)).toEqual([404, 404, 405]);
		});
	});

	it("F1 against real central: a CLI token for organization A posted to B's cli-token mint is refused 403 before any guard or mint; the browser session mints at B", async (): Promise<void> => {
		await withJoint(async (fixture, session) => {
			const { joint } = fixture;
			const secondOrganizationId = await createSecondOrganization(fixture);
			const eventsBefore = joint.link.events.length;
			const passagesBefore = joint.publicLink.passages.length;
			const refused = await cli(fixture, session, secondOrganizationId);
			const eventsAfterRefusal = joint.link.events.slice(eventsBefore);
			const browserAtSecond = await web(fixture, secondOrganizationId);
			expect({ status: refused.status, body: refused.body }).toEqual({
				status: 403,
				body: { error: 'organization-refused' },
			});
			expect(eventsAfterRefusal).toEqual([]);
			expect(joint.publicLink.passages.slice(passagesBefore)).toEqual([]);
			expect(mintedToken(browserAtSecond).url).toContain(
				`/v1/organizations/${secondOrganizationId}/ws/web`,
			);
		});
	});
});
