import { request as sendHttpRequest, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

import {
	organizationAuthorizationRevisions,
	verification,
	callPersonLink,
	signPersonLinkUpgradeProof as signCorePersonLinkUpgradeProof,
} from '@agent-collaboration/sign-in-core';
import {
	createMemoryProofKeyStore,
	openNodePersonLink,
	refreshFleetCli,
	signInFleetCli,
	type FleetCliSession,
} from '@agent-collaboration/sign-in-owner-cli';
import { eq, lt } from 'drizzle-orm';
import type { WebSocket as WorkerWebSocket } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	otherOrigin,
	personLinkFamily,
} from '#sign-in-test-support/fuzz/request-families/person-link';
import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import { jointSelected } from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import {
	checkPersonLinkArrival,
	personLinkArrivals,
	personLinkCentralStandIn,
	personLinkOpenedFrame,
	signPersonLinkUpgradeProof,
	type PersonLinkArrival,
} from '#sign-in-test-support/test-fixtures/controlled-central-person-link';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	publicKeys,
	setupFleetCli,
	setupJointFleetCli,
	type FleetFixture,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';
import { webSignInCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';

useControlledSignInClock();
useCentralProcessTeardown();

const upgrade = {
	connection: 'Upgrade',
	upgrade: 'websocket',
	'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
	'sec-websocket-version': '13',
} as const;
const refusalSchema = z.strictObject({ error: z.string() });

function withoutHeaders(
	headers: Readonly<Record<string, string>>,
	...names: readonly string[]
): Record<string, string> {
	return Object.fromEntries(Object.entries(headers).filter(([name]) => !names.includes(name)));
}

type LinkAnswer =
	| { readonly kind: 'opened'; readonly frame: string }
	| { readonly kind: 'refused'; readonly status: number; readonly error: string };

function nextFrame(socket: WorkerWebSocket): Promise<string> {
	return new Promise((resolveFrame, rejectFrame): void => {
		socket.addEventListener('close', (): void => rejectFrame(new Error('Closed before a frame')), {
			once: true,
		});
		socket.addEventListener(
			'message',
			(event): void => {
				if (typeof event.data === 'string') resolveFrame(event.data);
				else rejectFrame(new Error('Expected a text frame'));
			},
			{ once: true },
		);
	});
}

/** A refused upgrade as a real HTTP/1.1 client reads it from the harness edge, or its 101. */
function upgradeThroughEdge(props: {
	readonly url: URL;
	readonly method: string;
	readonly headers: Readonly<Record<string, string>>;
}): Promise<LinkAnswer> {
	return new Promise((resolveAnswer, rejectAnswer): void => {
		const outgoing = sendHttpRequest(props.url, {
			method: props.method,
			headers: props.headers,
			agent: false,
		});
		outgoing.once('upgrade', (_answer, socket: Duplex): void => {
			socket.destroy();
			resolveAnswer({ kind: 'opened', frame: '' });
		});
		outgoing.once('response', (answer: IncomingMessage): void => {
			let body = '';
			answer.setEncoding('utf8');
			answer.on('data', (chunk: string): void => {
				body += chunk;
			});
			answer.once('end', (): void => {
				try {
					resolveAnswer({
						kind: 'refused',
						status: answer.statusCode ?? 0,
						error: refusalSchema.parse(JSON.parse(body)).error,
					});
				} catch (error) {
					rejectAnswer(error);
				}
			});
		});
		outgoing.once('error', rejectAnswer);
		outgoing.end();
	});
}

/**
 * One upgrade to the public person-link route. On workerd it goes to the real `sign-in` Worker, so
 * the WebSocket the stand-in accepts reaches this client. On Node it goes through the harness edge
 * to the Node host's real listener, which forwards an admitted upgrade to the private socket it is
 * configured with; this plain harness has no central behind that socket, so an admitted upgrade
 * ends at the forward. The opened path against real central is the B2e suite below.
 */
async function openPersonLink(
	fixture: FleetFixture,
	init: {
		readonly method?: 'GET' | 'POST';
		readonly headers: Readonly<Record<string, string>>;
		readonly organizationId?: string;
	},
): Promise<LinkAnswer> {
	const url = new URL(
		`/api/fleet/person-link/${init.organizationId ?? fixture.target.organizationId}`,
		fixture.target.issuer,
	);
	const method = init.method ?? 'GET';
	if (fixture.harness.signInHost === 'cloudflare') {
		const worker = await fixture.harness.miniflare.getWorker('sign-in');
		const response = await worker.fetch(url.toString(), { method, headers: init.headers });
		if (response.status === 101) {
			const socket = response.webSocket;
			if (socket === null) throw new Error('A 101 without a WebSocket');
			const frame = nextFrame(socket);
			socket.accept();
			const opened: LinkAnswer = { kind: 'opened', frame: await frame };
			socket.close();
			return opened;
		}
		return {
			kind: 'refused',
			status: response.status,
			error: refusalSchema.parse(await response.json()).error,
		};
	}
	return upgradeThroughEdge({ url, method, headers: init.headers });
}

const onWorkerd = process.env.SIGN_IN_TEST_HOST !== 'node';
/**
 * Node: the listener admitted the upgrade and carried it to its configured private socket. In
 * this plain harness that socket is the provisioning peer, not central, and it answers any
 * person-link path 404; the listener passes that status on without the peer's body.
 */
const forwardedToPlainPeer = { kind: 'refused', status: 404, error: 'central-link-refused' };

describe('C8 part B: the person-link route', () => {
	let fixture: FleetFixture;
	let session: FleetCliSession;
	const browser = (): Record<string, string> => ({
		...upgrade,
		cookie: fixture.cookie,
		origin: new URL(fixture.target.issuer).origin,
	});
	async function cliHeaders(
		overrides: { readonly htu?: string; readonly jti?: string } = {},
	): Promise<Record<string, string>> {
		const htu =
			overrides.htu ??
			new URL(
				`/api/fleet/person-link/${fixture.target.organizationId}`,
				fixture.target.issuer,
			).toString();
		return {
			...upgrade,
			authorization: `DPoP ${session.accessToken}`,
			dpop: await signPersonLinkUpgradeProof({
				key: session.key,
				htu,
				jti: overrides.jti ?? fixture.io.nextId(),
				issuedAtSeconds: Math.floor(fixture.io.now() / 1000),
				accessToken: session.accessToken,
			}),
		};
	}
	async function arrivals(): Promise<readonly PersonLinkArrival[]> {
		return onWorkerd ? personLinkArrivals(fixture.harness.miniflare) : [];
	}
	async function check(
		arrival: PersonLinkArrival | undefined,
	): ReturnType<typeof checkPersonLinkArrival> {
		if (arrival === undefined) throw new Error('No upgrade reached the stand-in');
		return checkPersonLinkArrival({
			arrival,
			organizationId: fixture.target.organizationId,
			issuer: fixture.target.issuer,
			audience: fixture.harness.personLinkAudience ?? '',
			keys: await publicKeys(fixture.harness),
			now: fixture.io.now(),
		});
	}

	beforeAll(async () => {
		fixture = await setupFleetCli(
			onWorkerd ? { machineLinkStorageWorker: personLinkCentralStandIn() } : {},
		);
		// Each admitted upgrade first passes the organization's fleet-call guard; this peer stamps
		// the organization on use, so the guard lets the upgrade go on to the link.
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

	it('forwards a browser with a session and the exact Origin, with a person-link token and no cookie', async (): Promise<void> => {
		const before = (await arrivals()).length;
		const answer = await openPersonLink(fixture, { headers: browser() });
		if (!onWorkerd) {
			expect(answer).toEqual(forwardedToPlainPeer);
			return;
		}
		expect(answer).toEqual({ kind: 'opened', frame: personLinkOpenedFrame });
		const received = await arrivals();
		expect(received).toHaveLength(before + 1);
		const checked = await check(received.at(-1));
		if (checked.kind !== 'accepted') throw new Error(`Stand-in refused: ${checked.reason}`);
		expect(checked.claims).toMatchObject({
			iss: fixture.target.issuer,
			aud: fixture.harness.personLinkAudience,
			token_profile: 'person-link',
			organization_id: fixture.target.organizationId,
		});
		const permissions = z.array(z.string()).parse(checked.claims.permissions);
		expect(permissions).toContain('approval:decide');
		expect(permissions).toHaveLength(10);
		expect(permissions).toEqual([...new Set(permissions)].toSorted());
		expect(Object.keys(checked.claims).toSorted()).toEqual(
			[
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
				'sub',
				'token_profile',
			].toSorted(),
		);
	});

	it('refuses a wrong or missing Origin with 403, and no session with 401, before central', async (): Promise<void> => {
		const before = (await arrivals()).length;
		expect(
			await openPersonLink(fixture, {
				headers: { ...browser(), origin: otherOrigin(fixture.target.issuer) },
			}),
		).toEqual({ kind: 'refused', status: 403, error: 'origin-refused' });
		expect(await openPersonLink(fixture, { headers: withoutHeaders(browser(), 'origin') })).toEqual(
			{
				kind: 'refused',
				status: 403,
				error: 'origin-refused',
			},
		);
		expect(
			await openPersonLink(fixture, {
				headers: { ...browser(), cookie: 'better-auth.session_token=not-a-session' },
			}),
		).toEqual({ kind: 'refused', status: 401, error: 'session-required' });
		expect(await arrivals()).toHaveLength(before);
	});

	it('forwards a CLI with a valid token and proof, and refuses a proof for another URL or a replay', async (): Promise<void> => {
		const before = (await arrivals()).length;
		const headers = await cliHeaders();
		const answer = await openPersonLink(fixture, { headers });
		if (onWorkerd) {
			expect(answer).toEqual({ kind: 'opened', frame: personLinkOpenedFrame });
			const received = await arrivals();
			expect(received).toHaveLength(before + 1);
			expect((await check(received.at(-1))).kind).toBe('accepted');
		} else expect(answer).toEqual(forwardedToPlainPeer);
		const afterValid = (await arrivals()).length;
		expect(await openPersonLink(fixture, { headers })).toEqual({
			kind: 'refused',
			status: 401,
			error: 'proof-refused',
		});
		expect(
			await openPersonLink(fixture, {
				headers: await cliHeaders({
					htu: new URL('/api/fleet/person-link/elsewhere', fixture.target.issuer).toString(),
				}),
			}),
		).toEqual({ kind: 'refused', status: 401, error: 'proof-refused' });
		expect(await arrivals()).toHaveLength(afterValid);
	});

	it('refuses a non-member with 403, and a non-GET or non-upgrade request with 405', async (): Promise<void> => {
		const before = (await arrivals()).length;
		expect(
			await openPersonLink(fixture, {
				headers: browser(),
				organizationId: fixture.io.nextId(),
			}),
		).toEqual({ kind: 'refused', status: 403, error: 'organization-refused' });
		expect(
			await openPersonLink(fixture, {
				method: 'POST',
				headers: withoutHeaders(browser(), 'upgrade', 'connection'),
			}),
		).toEqual({
			kind: 'refused',
			status: 405,
			error: 'method-not-allowed',
		});
		expect(
			await openPersonLink(fixture, {
				headers: withoutHeaders(browser(), 'upgrade', 'connection'),
			}),
		).toEqual({
			kind: 'refused',
			status: 405,
			error: 'websocket-upgrade-required',
		});
		expect(await arrivals()).toHaveLength(before);
	});

	it('refuses the person-link request family before a token is minted', async (): Promise<void> => {
		const before = (await arrivals()).length;
		for (const variant of personLinkFamily.variants) {
			const generated = personLinkFamily.generate(
				fixture.target.organizationId,
				fixture.target.issuer,
				variant,
			);
			expect(
				await openPersonLink(fixture, {
					method: generated.init.method,
					headers: Object.fromEntries(generated.init.headers),
				}),
				variant,
			).toEqual({ kind: 'refused', status: generated.status, error: generated.error });
		}
		expect(await arrivals()).toHaveLength(before);
	});

	it.skipIf(!onWorkerd)(
		'signs an empty permission list for an organization member',
		async (): Promise<void> => {
			const invitation = await peoplePost(
				fixture.harness,
				'invite-member',
				{
					organizationId: fixture.target.organizationId,
					email: 'member@example.invalid',
					role: 'member',
				},
				fixture.cookie,
			);
			expect(invitation.status).toBe(200);
			const invitationId = z.object({ id: z.uuidv7() }).parse(await invitation.json()).id;
			await signInConfirmedPeopleBrowser({
				harness: fixture.harness,
				email: 'member@example.invalid',
			});
			expect(
				(await peoplePost(fixture.harness, 'accept-invitation', { invitationId })).status,
			).toBe(200);

			const answer = await openPersonLink(fixture, {
				headers: { ...browser(), cookie: fixture.harness.cookie() },
			});

			expect(answer).toEqual({ kind: 'opened', frame: personLinkOpenedFrame });
			const checked = await check((await arrivals()).at(-1));
			if (checked.kind !== 'accepted') throw new Error(`Stand-in refused: ${checked.reason}`);
			expect(checked.claims.permissions).toEqual([]);
		},
	);
});

it('refuses refresh and both person-link credentials when the organization still has the previous policy digest', async (): Promise<void> => {
	const fixture = await setupFleetCli(
		onWorkerd ? { machineLinkStorageWorker: personLinkCentralStandIn() } : {},
	);
	try {
		const store = createMemoryProofKeyStore(webSignInCrypto);
		const cli = await signInFleetCli({ target: fixture.target, store, io: fixture.io });
		expect(await store.load()).not.toBeNull();
		await fixture.harness.database
			.update(organizationAuthorizationRevisions)
			.set({
				// The digest on active organization fences created by 79d4b4a.
				permissionPolicyDigest: '2d31b5d72716e64e255d8858c231f593155289fb03ed354c4b762890667a3c22',
			})
			.where(eq(organizationAuthorizationRevisions.id, fixture.target.organizationId));
		const browserAnswer = await openPersonLink(fixture, {
			headers: {
				...upgrade,
				cookie: fixture.cookie,
				origin: new URL(fixture.target.issuer).origin,
			},
		});
		const htu = new URL(
			`/api/fleet/person-link/${fixture.target.organizationId}`,
			fixture.target.issuer,
		).toString();
		const cliAnswer = await openPersonLink(fixture, {
			headers: {
				...upgrade,
				authorization: `DPoP ${cli.accessToken}`,
				dpop: await signPersonLinkUpgradeProof({
					key: cli.key,
					htu,
					jti: fixture.io.nextId(),
					issuedAtSeconds: Math.floor(fixture.io.now() / 1000),
					accessToken: cli.accessToken,
				}),
			},
		});
		const refusal = { kind: 'refused', status: 503, error: 'authorization-unavailable' };
		expect([browserAnswer, cliAnswer]).toEqual([refusal, refusal]);
		if (onWorkerd) expect(await personLinkArrivals(fixture.harness.miniflare)).toEqual([]);

		const refreshReplies: Response[] = [];
		const refreshed = await refreshFleetCli({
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
		});
		expect(refreshed).toBeNull();
		expect(await store.load()).toBeNull();
		expect(refreshReplies).toHaveLength(1);
		const response = refreshReplies[0];
		if (response === undefined) throw new Error('Refresh did not reach Sign-in');
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: 'invalid_grant', message: 'policy-mismatch' });
	} finally {
		await fixture.harness.close();
	}
});

it.skipIf(!onWorkerd)(
	'answers 503 when the CENTRAL_LINK binding is unavailable',
	async (): Promise<void> => {
		const fixture = await setupFleetCli();
		try {
			expect(
				await openPersonLink(fixture, {
					headers: {
						...upgrade,
						cookie: fixture.cookie,
						origin: new URL(fixture.target.issuer).origin,
					},
				}),
			).toEqual({ kind: 'refused', status: 503, error: 'central-link-unavailable' });
		} finally {
			await fixture.harness.close();
		}
	},
);

it('is off without the person-link audience: 503 person-link-not-configured, and nothing reaches central', async (): Promise<void> => {
	const fixture = await setupFleetCli({
		personLinkAudience: 'absent',
		...(onWorkerd ? { machineLinkStorageWorker: personLinkCentralStandIn() } : {}),
	});
	try {
		expect(
			await openPersonLink(fixture, {
				headers: {
					...upgrade,
					cookie: fixture.cookie,
					origin: new URL(fixture.target.issuer).origin,
				},
			}),
		).toEqual({ kind: 'refused', status: 503, error: 'person-link-not-configured' });
		if (onWorkerd) expect(await personLinkArrivals(fixture.harness.miniflare)).toEqual([]);
	} finally {
		await fixture.harness.close();
	}
});

it('refuses a used CLI proof replayed in its last accepted second, after the store cleans expired markers', async (): Promise<void> => {
	const fixture = await setupFleetCli(
		onWorkerd ? { machineLinkStorageWorker: personLinkCentralStandIn() } : {},
	);
	fixture.harness.centralProvisioning.replyWith('provisioned');
	try {
		const session = await signInFleetCli({
			target: fixture.target,
			store: createMemoryProofKeyStore(webSignInCrypto),
			io: fixture.io,
		});
		// Signed 10 s before now, so its last accepted second still falls inside the token's lifetime.
		const proofIssuedAt = Math.floor(fixture.io.now() / 1000) - 10;
		const headers = {
			...upgrade,
			authorization: `DPoP ${session.accessToken}`,
			dpop: await signPersonLinkUpgradeProof({
				key: session.key,
				htu: new URL(
					`/api/fleet/person-link/${fixture.target.organizationId}`,
					fixture.target.issuer,
				).toString(),
				jti: fixture.io.nextId(),
				issuedAtSeconds: proofIssuedAt,
				accessToken: session.accessToken,
			}),
		};
		expect(await openPersonLink(fixture, { headers })).toEqual(
			onWorkerd ? { kind: 'opened', frame: personLinkOpenedFrame } : forwardedToPlainPeer,
		);
		const arrivalsAfterFirst = onWorkerd
			? (await personLinkArrivals(fixture.harness.miniflare)).length
			: 0;
		// Better Auth's default maximum proof age is 300 s; it accepts through the whole second
		// iat + 300. Move a few hundred milliseconds into that last accepted second.
		const lastAcceptedInstant = (proofIssuedAt + 300) * 1000 + 300;
		await fixture.setTime(lastAcceptedInstant);
		// The store's own verification cleanup: every row whose expiresAt is before now, by millisecond.
		await fixture.harness.database
			.delete(verification)
			.where(lt(verification.expiresAt, new Date(lastAcceptedInstant)));
		expect(await openPersonLink(fixture, { headers })).toEqual({
			kind: 'refused',
			status: 401,
			error: 'proof-refused',
		});
		if (onWorkerd)
			expect(await personLinkArrivals(fixture.harness.miniflare)).toHaveLength(arrivalsAfterFirst);
	} finally {
		await fixture.harness.close();
	}
});

it('refuses a CLI token issued for one organization at another the person also administers: 403, with nothing sent to central and no hop', async (): Promise<void> => {
	// Arrange: the CLI token names organization A; the owner then creates organization B, where
	// the same person holds a live owner membership.
	const fixture = await setupFleetCli(
		onWorkerd ? { machineLinkStorageWorker: personLinkCentralStandIn() } : {},
	);
	fixture.harness.centralProvisioning.replyWith('provisioned');
	try {
		const session = await signInFleetCli({
			target: fixture.target,
			store: createMemoryProofKeyStore(webSignInCrypto),
			io: fixture.io,
		});
		const created = await peoplePost(
			fixture.harness,
			'create',
			{ name: 'Second organization', slug: 'second-organization' },
			fixture.cookie,
		);
		expect(created.status).toBe(200);
		const secondOrganizationId = z.object({ id: z.uuidv7() }).parse(await created.json()).id;
		await fixture.harness.settleDeferredWork();
		const secondRoute = new URL(
			`/api/fleet/person-link/${secondOrganizationId}`,
			fixture.target.issuer,
		);
		const peerArrivalsBefore = fixture.harness.centralProvisioning.arrivals.length;
		const linkArrivalsBefore = onWorkerd
			? (await personLinkArrivals(fixture.harness.miniflare)).length
			: 0;

		// Act: a valid token and a fresh proof for B's own URL.
		const refused = await openPersonLink(fixture, {
			organizationId: secondOrganizationId,
			headers: {
				...upgrade,
				authorization: `DPoP ${session.accessToken}`,
				dpop: await signPersonLinkUpgradeProof({
					key: session.key,
					htu: secondRoute.toString(),
					jti: fixture.io.nextId(),
					issuedAtSeconds: Math.floor(fixture.io.now() / 1000),
					accessToken: session.accessToken,
				}),
			},
		});
		const peerArrivalsAfterRefusal = fixture.harness.centralProvisioning.arrivals.length;
		const linkArrivalsAfterRefusal = onWorkerd
			? (await personLinkArrivals(fixture.harness.miniflare)).length
			: 0;
		// Control: the person's own browser session is admitted at B, through the guard to the hop.
		const browserAtSecond = await openPersonLink(fixture, {
			organizationId: secondOrganizationId,
			headers: {
				...upgrade,
				cookie: fixture.cookie,
				origin: new URL(fixture.target.issuer).origin,
			},
		});

		// Assert: refused with nothing sent to central, no guard exchange and no hop or link. The
		// guard itself only calls central when the organization's stamp or revisions are due; that
		// a refused upgrade never reaches the guard or the signer is the route and guarded-forward
		// unit tests' proof.
		expect(refused).toEqual({ kind: 'refused', status: 403, error: 'organization-refused' });
		expect(peerArrivalsAfterRefusal).toBe(peerArrivalsBefore);
		expect(linkArrivalsAfterRefusal).toBe(linkArrivalsBefore);
		expect(browserAtSecond).toEqual(
			onWorkerd ? { kind: 'opened', frame: personLinkOpenedFrame } : forwardedToPlainPeer,
		);
		// The control's hop is visible where this host carries it: Node to its configured socket
		// (the plain peer), workerd to the CENTRAL_LINK stand-in.
		if (onWorkerd)
			expect(await personLinkArrivals(fixture.harness.miniflare)).toHaveLength(
				linkArrivalsAfterRefusal + 1,
			);
		else
			expect(fixture.harness.centralProvisioning.arrivals.length).toBeGreaterThan(
				peerArrivalsAfterRefusal,
			);
	} finally {
		await fixture.harness.close();
	}
});

describe.runIf(jointSelected)('C8 part B against real central (B2e)', () => {
	it('a browser session and a CLI credential each open the link through the host’s real path, and central answers a call on it; a refused Origin never reaches central', async (): Promise<void> => {
		// Arrange: Node goes edge, listener, fault hop, Tokio central's private socket; workerd
		// goes edge, sign-in Worker, CENTRAL_LINK, central's own bridge.
		const fixture = await setupJointFleetCli();
		const { target, io, joint } = fixture;
		try {
			const session = await signInFleetCli({
				target,
				store: createMemoryProofKeyStore(webSignInCrypto),
				io,
			});
			const route = new URL(`/api/fleet/person-link/${target.organizationId}`, target.issuer);
			const link = new URL(route);
			link.protocol = 'ws:';
			const origin = new URL(target.issuer).origin;
			const listOnce = async (headers: Readonly<Record<string, string>>): Promise<unknown> => {
				const connection = await openNodePersonLink({ url: link.toString(), headers });
				if (connection.kind !== 'open') return { kind: 'not-opened' };
				try {
					return await callPersonLink({
						socket: connection.socket,
						call: 'listOrganizationWorkspaces',
						correlationId: io.nextId(),
						organizationId: target.organizationId,
						body: { operationId: io.nextId(), after: null, limit: 100 },
					});
				} finally {
					connection.close();
				}
			};
			const passagesBefore = joint.link.personLinks.length;
			// Act
			const browserAnswer = await listOnce({ cookie: fixture.cookie, origin });
			const cliAnswer = await listOnce({
				authorization: `DPoP ${session.accessToken}`,
				dpop: await signCorePersonLinkUpgradeProof(webSignInCrypto, {
					key: session.key,
					htu: route.toString(),
					jti: io.nextId(),
					issuedAtSeconds: Math.floor(io.now() / 1000),
					accessToken: session.accessToken,
				}),
			});
			const passagesAfterAdmitted = joint.link.personLinks.length;
			const refusedOrigin = await listOnce({
				cookie: fixture.cookie,
				origin: otherOrigin(target.issuer),
			});
			// Assert: central answered both calls on its own links; each passed the hop once.
			const answered = { kind: 'answered', answer: { workspaces: [], next: null } };
			expect([browserAnswer, cliAnswer]).toEqual([answered, answered]);
			expect(joint.link.personLinks.slice(passagesBefore).map(({ path }) => path)).toEqual([
				`/v1/organizations/${target.organizationId}/person-link`,
				`/v1/organizations/${target.organizationId}/person-link`,
			]);
			// The refused Origin opened nothing and no upgrade reached central.
			expect(refusedOrigin).toEqual({ kind: 'not-opened' });
			expect(joint.link.personLinks).toHaveLength(passagesAfterAdmitted);
		} finally {
			await joint.close();
		}
	});
});
