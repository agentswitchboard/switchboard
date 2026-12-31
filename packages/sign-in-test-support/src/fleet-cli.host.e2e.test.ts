import {
	personCliLogin,
	personProofKeyThumbprint,
	personOrganizationAuthorizationRevisions as personFence,
	session as sessionTable,
	signTokenEndpointProof,
} from '@agent-collaboration/sign-in-core';
import {
	createMemoryProofKeyStore,
	fleetCliSession,
	FleetCliTokenRefusal,
	refreshFleetCli,
	runFleetAdminCommand,
	selectProofKeyStore,
	signInFleetCli,
	type FleetCliSession,
} from '@agent-collaboration/sign-in-owner-cli';
import { eq, sql } from 'drizzle-orm';
import { calculateJwkThumbprint, decodeJwt, jwtVerify } from 'jose';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import { observeCentral } from '#sign-in-test-support/test-fixtures/b2e/central-observation';
import { jointSelected } from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { expectNoIssuedCredentials } from '#sign-in-test-support/test-fixtures/credential-free-refusal';
import { mintCliToken } from '#sign-in-test-support/test-fixtures/direct-person-link';
import {
	createRequest,
	fakeSecurityRunner,
	initialTime,
	ownerEmail,
	publicKeys,
	setupFleetCli,
	setupJointFleetCli,
	sha256,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import { webSignInCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';

useControlledSignInClock();
// A B2e case whose `finally` never runs leaves its central running; this file's teardown ends it.
useCentralProcessTeardown();

it('fleet CLI: loopback sign-in binds the token and refresh credential to the CLI key; refresh needs no browser', async () => {
	// Arrange
	const fixture = await setupFleetCli();
	const { harness, target, io } = fixture;
	try {
		const store = createMemoryProofKeyStore(webSignInCrypto);
		// Act: sign in, then refresh.
		const session = await signInFleetCli({ target, store, io });
		const heldAfterSignIn = await store.load();
		const refreshed = await refreshFleetCli({ target, store, io });
		const heldAfterRefresh = await store.load();
		// Assert: the issuer signed both tokens, for the admin audience, bound to this key.
		const thumbprint = await calculateJwkThumbprint(session.key.publicJwk, 'sha256');
		expect(await personProofKeyThumbprint(webSignInCrypto, session.key)).toBe(thumbprint);
		const keys = await publicKeys(harness);
		for (const token of [session.accessToken, refreshed?.accessToken ?? '']) {
			const verified = await jwtVerify(token, keys, {
				issuer: harness.issuer,
				audience: target.centralAdminAudience,
				typ: 'at+jwt',
				currentDate: new Date(initialTime),
			});
			expect(verified.payload).toMatchObject({
				token_profile: 'person-fleet',
				client_id: target.ownerFleetCliClientId,
				cnf: { jkt: thumbprint },
			});
		}
		expect(refreshed?.accessToken).not.toBe(session.accessToken);
		expect(fixture.browserVisits()).toBe(1);
		expect(heldAfterSignIn?.refreshToken).toEqual(expect.any(String));
		expect(heldAfterRefresh?.refreshToken).not.toBe(heldAfterSignIn?.refreshToken);
	} finally {
		await harness.close();
	}
});

/** One raw refresh-grant call, read before the CLI maps it: status and body as the issuer sent. */
async function rawRefresh(props: {
	readonly fixture: Awaited<ReturnType<typeof setupFleetCli>>;
	readonly key: FleetCliSession['key'];
	readonly refreshToken: string;
}): Promise<{ readonly status: number; readonly body: unknown }> {
	const { fixture } = props;
	const tokenEndpoint = new URL('/api/auth/oauth2/token', fixture.harness.issuer).toString();
	const response = await fetch(tokenEndpoint, {
		method: 'POST',
		headers: {
			'content-type': 'application/x-www-form-urlencoded',
			dpop: await signTokenEndpointProof(webSignInCrypto, {
				key: props.key,
				htu: tokenEndpoint,
				requestId: fixture.io.nextId(),
				issuedAtSeconds: Math.floor(fixture.io.now() / 1000),
			}),
		},
		body: new URLSearchParams({
			grant_type: 'refresh_token',
			refresh_token: props.refreshToken,
			client_id: fixture.target.ownerFleetCliClientId,
			resource: fixture.target.centralAdminAudience,
		}),
	});
	return { status: response.status, body: z.unknown().parse(await response.json()) };
}

async function ownerPairRevision(
	fixture: Awaited<ReturnType<typeof setupFleetCli>>,
	personId: string,
): Promise<number | undefined> {
	return (
		await fixture.harness.database
			.select({ revision: personFence.revision })
			.from(personFence)
			.where(eq(personFence.personId, personId))
	)[0]?.revision;
}

it("fleet CLI: with Keychain custody each fresh store instance (a later CLI run's store over one shared stand-in keychain) refreshes from the credential the previous one rotated, same key, no fallback", async () => {
	// Arrange: three fresh store instances (not OS subprocesses) over one stand-in keychain,
	// through the production store selection.
	const fixture = await setupFleetCli();
	const { harness, target, io } = fixture;
	try {
		const runner = fakeSecurityRunner();
		const warnings: string[] = [];
		const freshStore = (): ReturnType<typeof selectProofKeyStore> =>
			selectProofKeyStore({
				platform: 'darwin',
				memoryOnly: false,
				runner,
				crypto: webSignInCrypto,
				issuer: target.issuer,
				clientId: target.ownerFleetCliClientId,
				warn: (message) => warnings.push(message),
			});
		// Act
		const signedIn = await signInFleetCli({ target, store: freshStore(), io });
		const secondStore = freshStore();
		const second = await refreshFleetCli({ target, store: secondStore, io });
		const thirdStore = freshStore();
		const third = await refreshFleetCli({ target, store: thirdStore, io });
		// Assert: no fallback, and the third store used the credential the second one rotated.
		expect(warnings).toEqual([]);
		expect([secondStore.custody, thirdStore.custody]).toEqual(['keychain', 'keychain']);
		expect(second).not.toBeNull();
		expect(third).not.toBeNull();
		const thumbprint = await calculateJwkThumbprint(signedIn.key.publicJwk, 'sha256');
		for (const session of [second, third])
			expect(decodeJwt(session?.accessToken ?? '').cnf).toEqual({ jkt: thumbprint });
		expect(fixture.browserVisits()).toBe(1);
	} finally {
		await harness.close();
	}
});

it('fleet CLI: a refresh with another key is invalid_dpop_proof and leaves the credential usable; native sign-out ends the browser session and not the CLI login', async () => {
	// Arrange
	const fixture = await setupFleetCli();
	const { harness, target, io } = fixture;
	try {
		const store = createMemoryProofKeyStore(webSignInCrypto);
		const session = await signInFleetCli({ target, store, io });
		const held = await store.load();
		if (held === null) throw new Error('No credential held');
		const personId = z.string().parse(decodeJwt(session.accessToken).sub);
		const loginId = z.string().parse(decodeJwt(session.accessToken).sid);
		const [login] = await harness.database
			.select({ approvingSessionId: personCliLogin.approvingSessionId })
			.from(personCliLogin)
			.where(eq(personCliLogin.id, loginId));
		const approvingSessionId = z.string().parse(login?.approvingSessionId);
		const readApprovingSession = (): Promise<{ readonly id: string }[]> =>
			harness.database
				.select({ id: sessionTable.id })
				.from(sessionTable)
				.where(eq(sessionTable.id, approvingSessionId));
		const sessionBeforeSignOut = await readApprovingSession();
		// Act: the latest unconsumed refresh credential, with a different key.
		const wrongKey = await rawRefresh({
			fixture,
			key: await createMemoryProofKeyStore(webSignInCrypto).createKey(),
			refreshToken: held.refreshToken,
		});
		// The same credential with the right key still works: the refusal consumed nothing.
		const rightKey = await refreshFleetCli({ target, store, io });
		const rotated = await store.load();
		if (rotated === null) throw new Error('No rotated credential');
		// Native sign-out, through the production fenced adapter.
		const revisionBeforeSignOut = await ownerPairRevision(fixture, personId);
		const signOut = await harness.auth('/__auth-proof/authorization-fence', {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie: fixture.cookie },
			body: JSON.stringify({ kind: 'native', path: 'sign-out', body: {} }),
		});
		const sessionAfterSignOut = await readApprovingSession();
		const signedOut = await rawRefresh({
			fixture,
			key: rotated.key,
			refreshToken: rotated.refreshToken,
		});
		// Assert
		expect(wrongKey.status).toBeGreaterThanOrEqual(400);
		expect(wrongKey.body).toMatchObject({ error: 'invalid_dpop_proof' });
		expectNoIssuedCredentials(wrongKey.body);
		expect(rightKey).not.toBeNull();
		expect(signOut.status).toBe(200);
		expect(sessionBeforeSignOut).toEqual([{ id: approvingSessionId }]);
		expect(sessionAfterSignOut).toEqual([]);
		expect(await ownerPairRevision(fixture, personId)).toBe((revisionBeforeSignOut ?? 0) + 1);
		expect(signedOut.status).toBe(200);
		const continued = z.object({ access_token: z.string() }).parse(signedOut.body);
		expect(decodeJwt(continued.access_token).sid).toBe(loginId);
	} finally {
		await harness.close();
	}
});

it('fleet CLI: once its login is revoked the refresh is invalid_grant with no credential, and the CLI clears its store', async () => {
	const fixture = await setupFleetCli();
	const { harness, target, io } = fixture;
	try {
		const store = createMemoryProofKeyStore(webSignInCrypto);
		await signInFleetCli({ target, store, io });
		const held = await store.load();
		if (held === null) throw new Error('No credential held');
		const revoked = await fetch(new URL('/api/auth/oauth2/revoke', harness.issuer), {
			method: 'POST',
			body: new URLSearchParams({
				token: held.refreshToken,
				client_id: target.ownerFleetCliClientId,
			}),
		});
		expect(revoked.status).toBe(200);
		const raw = await rawRefresh({ fixture, key: held.key, refreshToken: held.refreshToken });
		expect(raw.status).toBe(400);
		expect(raw.body).toMatchObject({ error: 'invalid_grant' });
		expectNoIssuedCredentials(raw.body);
		expect(await refreshFleetCli({ target, store, io })).toBeNull();
		expect(await store.load()).toBeNull();
	} finally {
		await harness.close();
	}
});

it('fleet CLI: a login the issuer cannot renew for the moment stays saved, and the next command uses it', async () => {
	const fixture = await setupFleetCli();
	const { harness, target, io } = fixture;
	harness.centralProvisioning.replyWith('provisioned');
	try {
		const store = createMemoryProofKeyStore(webSignInCrypto);
		const signedIn = await signInFleetCli({ target, store, io });
		const saved = await store.load();
		const loginId = decodeJwt(signedIn.accessToken).sid;
		expect(loginId).toBeTypeOf('string');
		const refusals: Response[] = [];
		const props = {
			target,
			store,
			io: {
				...io,
				async fetch(input: URL | string, init?: RequestInit): Promise<Response> {
					const response = await io.fetch(input, init);
					if (!response.ok) refusals.push(response.clone());
					return response;
				},
			},
		};

		// The issuer's own store fails while it renews the login.
		await harness.database.run(sql`CREATE TRIGGER fail_cli_login_renewal
			BEFORE UPDATE ON person_cli_login
			BEGIN SELECT RAISE(ABORT, 'forced login renewal failure'); END`);
		const refreshRefused: unknown = await refreshFleetCli(props).catch((error: unknown) => error);
		const commandRefused: unknown = await fleetCliSession(props).catch((error: unknown) => error);
		await harness.database.run(sql`DROP TRIGGER fail_cli_login_renewal`);

		for (const error of [refreshRefused, commandRefused]) {
			expect(error).toBeInstanceOf(FleetCliTokenRefusal);
			expect(error).toMatchObject({ status: 503, error: 'temporarily_unavailable' });
		}
		expect(refusals.map((response) => response.headers.get('retry-after'))).toEqual(['5', '5']);
		expect(await store.load()).toBe(saved);

		const refreshed = await refreshFleetCli(props);
		const rotated = await store.load();
		const session = await fleetCliSession(props);

		expect(decodeJwt(refreshed?.accessToken ?? '').sid).toBe(loginId);
		expect(decodeJwt(session.accessToken).sid).toBe(loginId);
		expect(rotated?.key).toBe(saved?.key);
		expect(rotated?.refreshToken).not.toBe(saved?.refreshToken);
		expect(fixture.browserVisits()).toBe(1);
		const minted = await mintCliToken({
			issuer: target.issuer,
			organizationId: target.organizationId,
			session,
			nowMilliseconds: io.now(),
			nextId: io.nextId,
		});
		expect(minted.status).toBe(200);
	} finally {
		await harness.close();
	}
});

describe.runIf(jointSelected)('fleet CLI over the person link against real central (B2e)', () => {
	it('a create over the person link is applied by central once; the link carried the CLI token and a proof signed with its bound key', async () => {
		// Arrange
		const fixture = await setupJointFleetCli();
		const { target, io, joint } = fixture;
		try {
			const store = createMemoryProofKeyStore(webSignInCrypto);
			const session = await signInFleetCli({ target, store, io });
			const operation = createRequest(fixture);
			// Act
			const created = await runFleetAdminCommand({
				target,
				store,
				session,
				request: operation,
				io,
				confirmSecondFactor: async () => {
					throw new Error('no step-up expected');
				},
			});
			// Assert: central answered created, and holds the one workspace under the operation.
			expect(created).toMatchObject({
				kind: 'answered',
				answer: {
					result: 'created',
					workspace: { workspaceId: operation.body.operationId, name: 'research' },
				},
			});
			const observed = await observeCentral(joint, target.organizationId);
			expect(observed.workspaces).toEqual([
				{ workspaceId: operation.body.operationId, name: 'research' },
			]);
			expect(
				observed.records.filter(
					(record) =>
						record.kind === 'workspaceCreated' && record.requestId === operation.body.operationId,
				),
			).toHaveLength(1);
			// The one link's token was minted at the CLI mint with this session's token and a proof by
			// the key the token is bound to; the CLI dialled central's own /ws/cli with only the two
			// subprotocol entries, and the token it offered is a CLI person-link token.
			const thumbprint = await calculateJwkThumbprint(session.key.publicJwk, 'sha256');
			expect(fixture.links).toEqual([
				expect.objectContaining({
					opened: true,
					accessTokenSha256: sha256(session.accessToken),
					proofJwkThumbprint: thumbprint,
					protocols: ['switchboard.v1', 'bearer.<token>'],
					bearerClaims: expect.objectContaining({ token_profile: 'person-ws-cli' }),
				}),
			]);
			expect(fixture.links[0]?.mintUrl?.pathname).toBe(
				`/api/fleet/organizations/${target.organizationId}/ws/cli-token`,
			);
			expect(fixture.links[0]?.url.toString()).toBe(
				`${joint.publicLink.webSocketOrigin}/v1/organizations/${target.organizationId}/ws/cli`,
			);
			expect(joint.publicLink.passages.at(-1)).toMatchObject({
				route: 'cli',
				origins: [],
				status: 101,
			});
		} finally {
			await joint.close();
		}
	});

	it('after a stale factor, a real app confirmation, a same-key refresh and one retry on a new link apply once; a cancelled confirmation refreshes and retries nothing', async () => {
		// Arrange: past central's 900-second window since the owner's app confirmation.
		const fixture = await setupJointFleetCli();
		const { harness, target, io, joint } = fixture;
		try {
			const store = createMemoryProofKeyStore(webSignInCrypto);
			await fixture.setTime(initialTime + 901_000);
			const session = await signInFleetCli({ target, store, io });
			const cancelledOperation = createRequest(fixture, 'cancelled');
			const tokenCalls = (): number =>
				fixture.sent.filter((request) => request.url.pathname === '/api/auth/oauth2/token').length;
			const tokenCallsBefore = tokenCalls();
			// Act: first a cancelled confirmation, then a confirmed one.
			const cancelled = await runFleetAdminCommand({
				target,
				store,
				session,
				request: cancelledOperation,
				io,
				confirmSecondFactor: async () => false,
			});
			const tokenCallsAfterCancel = tokenCalls();
			const linksAfterCancel = fixture.links.length;
			const operation = createRequest(fixture);
			const confirmed = await runFleetAdminCommand({
				target,
				store,
				session,
				request: operation,
				io,
				confirmSecondFactor: async () =>
					(await harness.totpAuthenticator.confirmApp(ownerEmail, harness.auth)).ok,
			});
			// Assert: the cancelled run opened one link and refreshed nothing.
			expect(cancelled).toEqual({ kind: 'not-confirmed' });
			expect(tokenCallsAfterCancel).toBe(tokenCallsBefore);
			expect(linksAfterCancel).toBe(1);
			expect(confirmed).toMatchObject({ kind: 'answered', answer: { result: 'created' } });
			expect(tokenCalls()).toBe(tokenCallsBefore + 1);
			// Refused on one link, applied on a new one: same key, a new token, a new proof.
			const [refused, applied] = fixture.links.slice(linksAfterCancel);
			expect(fixture.links.slice(linksAfterCancel)).toHaveLength(2);
			expect(applied?.proofJwkThumbprint).toBe(refused?.proofJwkThumbprint);
			expect(applied?.accessTokenSha256).not.toBe(refused?.accessTokenSha256);
			expect(applied?.proofSha256).not.toBe(refused?.proofSha256);
			// Central holds only the confirmed workspace; the cancelled one was never created.
			expect((await observeCentral(joint, target.organizationId)).workspaces).toEqual([
				{ workspaceId: operation.body.operationId, name: 'research' },
			]);
		} finally {
			await joint.close();
		}
	});
});
