import { createHash } from 'node:crypto';

import {
	createPersonProofKey,
	oauthRefreshToken,
	personCliLogin,
	session as sessionTable,
	uuid7Schema,
} from '@agent-collaboration/sign-in-core';
import {
	createMemoryProofKeyStore,
	postJsonWithNodeHttp,
	signInFleetCli,
} from '@agent-collaboration/sign-in-owner-cli';
import { eq } from 'drizzle-orm';
import { decodeJwt, type createLocalJWKSet } from 'jose';
import { expect } from 'vitest';
import { z } from 'zod';

import {
	createPersonCliClient,
	readCliAnswer,
	type CliAnswer,
	type CliCredentials,
	type CliMac,
	type PersonCliClient,
} from '#sign-in-test-support/refresh-chains/person-cli-client';
import { controlledSignInIds } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import {
	initialTime,
	publicKeys,
	setupFleetCli,
	type FleetFixture,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import { peoplePost } from '#sign-in-test-support/test-fixtures/people-browser-login';

export const hourMs = 60 * 60 * 1000;
export const dayMs = 24 * hourMs;

export type StoredRefreshToken = typeof oauthRefreshToken.$inferSelect;
export type StoredCliLogin = typeof personCliLogin.$inferSelect;

/** One sign-in host with its owner, whose Macs sign in on the command line. */
export interface PersonCliHost {
	readonly fixture: FleetFixture;
	readonly client: PersonCliClient;
	readonly organizationId: string;
	readonly otherOrganizationId: string;
	readonly nowMs: () => number;
	readonly setTime: (milliseconds: number) => Promise<void>;
	/** Puts the clock and the owner's browser session back to where the first case found them. */
	readonly restoreBrowser: () => Promise<void>;
	/** Signs the owner's browser in again now, with the login's own organization selected. */
	readonly renewBrowser: () => Promise<void>;
	/** The browser's own sign-out, through the production authorization fence. */
	readonly signOutBrowser: () => Promise<void>;
	readonly selectBrowserOrganization: (organizationId: string | null) => Promise<void>;
	readonly signIn: (method: CliSignInMethod, cookie?: string) => Promise<CliMac>;
	/** The answer to a loopback sign-in's code exchange, whatever it was. */
	readonly exchangeLoopbackCode: (cookie?: string) => Promise<{
		readonly answer: CliAnswer;
		readonly mac: Pick<CliMac, 'address' | 'key'>;
	}>;
	readonly credentials: (answer: CliAnswer, mac: Pick<CliMac, 'key'>) => Promise<CliCredentials>;
	readonly storedLogin: (loginId: string) => Promise<StoredCliLogin | undefined>;
	readonly storedChain: (loginId: string) => Promise<readonly StoredRefreshToken[]>;
	readonly close: () => Promise<void>;
}

export type CliSignInMethod = 'loopback' | 'device-code';

export function refreshTokenDigest(refreshToken: string): string {
	return createHash('sha256').update(refreshToken).digest('base64url');
}

export async function startPersonCliHost(): Promise<PersonCliHost> {
	const fixture = await setupFleetCli();
	try {
		return await preparePersonCliHost(fixture);
	} catch (error) {
		await fixture.harness.close();
		throw error;
	}
}

async function preparePersonCliHost(fixture: FleetFixture): Promise<PersonCliHost> {
	const { harness, io, target } = fixture;
	harness.centralProvisioning.replyWith('provisioned');
	harness.centralProvisioning.replyToPushesWith('acknowledge');
	const { organizationId } = target;
	const secondOrganization = await peoplePost(harness, 'create', {
		name: 'Second',
		slug: 'second',
	});
	const otherOrganizationId = z
		.object({ id: z.uuidv7() })
		.parse(await secondOrganization.json()).id;
	expect((await peoplePost(harness, 'set-active', { organizationId })).status).toBe(200);
	await harness.settleDeferredWork();
	const [browserSession, ...otherSessions] = await harness.database.select().from(sessionTable);
	if (browserSession === undefined || otherSessions.length > 0)
		throw new Error('The owner should have exactly one browser session');

	let nowMs: number = initialTime;
	let signingKeys: ReturnType<typeof createLocalJWKSet> | undefined;
	const sendFromCli = (address: string, pathname: string, init?: RequestInit): Promise<Response> =>
		fetch(harness.issuer + pathname, {
			...init,
			headers: {
				...Object.fromEntries(new Headers(init?.headers)),
				...harness.clientAddressHeaders(address),
			},
		});
	const client = createPersonCliClient({
		issuer: harness.issuer,
		clientId: target.ownerFleetCliClientId,
		audience: target.centralAdminAudience,
		crypto: io.crypto,
		nextId: () => controlledSignInIds.nextId(),
		now: () => nowMs,
		send: sendFromCli,
		postJson: (address, pathname, { headers, body }) =>
			postJsonWithNodeHttp(harness.issuer + pathname, {
				headers: { ...headers, ...harness.clientAddressHeaders(address) },
				body,
			}),
	});

	async function putBrowserSession(row: typeof sessionTable.$inferSelect): Promise<void> {
		await harness.database.delete(sessionTable).where(eq(sessionTable.id, row.id));
		await harness.database.insert(sessionTable).values(row);
	}

	async function setTime(milliseconds: number): Promise<void> {
		await fixture.setTime(milliseconds);
		nowMs = milliseconds;
	}

	async function credentials(answer: CliAnswer, mac: Pick<CliMac, 'key'>): Promise<CliCredentials> {
		signingKeys ??= await publicKeys(harness);
		return client.readCredentials(answer, mac.key, signingKeys);
	}

	async function exchangeLoopbackCode(
		cookie = fixture.cookie,
	): Promise<{ readonly answer: CliAnswer; readonly mac: Pick<CliMac, 'address' | 'key'> }> {
		// Each Mac has its own address, so one case's requests never spend another's rate limit.
		const address = controlledSignInIds.nextId();
		const store = createMemoryProofKeyStore(io.crypto);
		let created: CliMac['key'] | undefined;
		let answer: CliAnswer | undefined;
		const signingIn = signInFleetCli({
			target,
			store: {
				...store,
				createKey: async () => (created = await store.createKey()),
			},
			io: {
				...io,
				now: () => nowMs,
				async fetch(input, init) {
					const response = await sendFromCli(address, new URL(String(input)).pathname, init);
					answer = await readCliAnswer(response.clone());
					return response;
				},
				async browser(url) {
					const authorization = new URL(new URL(url).searchParams.get('authorize') ?? 'invalid:');
					const authorized = await harness.authAsBrowser(
						address,
						authorization.pathname + authorization.search,
						{ headers: { cookie, 'sec-fetch-mode': 'navigate', accept: 'text/html' } },
					);
					const location = authorized.headers.get('location');
					if (location === null)
						throw new Error(`Authorization gave no redirect (${authorized.status})`);
					await fetch(location);
				},
			},
		});
		await signingIn.catch((error: unknown) => {
			// The CLI reports a refused exchange by throwing; the answer it saw is what cases read.
			if (answer === undefined) throw error;
		});
		if (answer === undefined || created === undefined)
			throw new Error('The CLI never exchanged its code');
		return { answer, mac: { address, key: created } };
	}

	async function redeemDeviceCode(
		cookie = fixture.cookie,
	): Promise<{ readonly answer: CliAnswer; readonly mac: Pick<CliMac, 'address' | 'key'> }> {
		const mac = {
			address: controlledSignInIds.nextId(),
			key: await createPersonProofKey(io.crypto),
		};
		const started = await sendFromCli(mac.address, '/api/auth/device/code', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id: target.ownerFleetCliClientId,
				organization_id: organizationId,
				scope: 'fleet:admin offline_access',
				resource: target.centralAdminAudience,
			}),
		});
		expect(started.status, 'device code start').toBe(200);
		const code = z
			.object({ device_code: z.string(), user_code: z.string() })
			.parse(await started.json());
		const approved = await harness.authAsBrowser(mac.address, '/api/auth/cli-device/approve', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: harness.issuer, cookie },
			body: JSON.stringify({ userCode: code.user_code }),
		});
		expect(approved.status, 'device code approval').toBe(200);
		const answer = await client.token(mac, {
			grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
			device_code: code.device_code,
		});
		return { answer, mac };
	}

	return {
		fixture,
		client,
		organizationId,
		otherOrganizationId,
		nowMs: () => nowMs,
		setTime,
		async restoreBrowser() {
			await setTime(initialTime);
			signingKeys = undefined;
			await putBrowserSession(browserSession);
		},
		renewBrowser: () =>
			putBrowserSession({
				...browserSession,
				createdAt: new Date(nowMs),
				updatedAt: new Date(nowMs),
				expiresAt: new Date(nowMs + 8 * hourMs),
				secondFactorAt: nowMs,
			}),
		async signOutBrowser() {
			const signedOut = await harness.auth('/__auth-proof/authorization-fence', {
				method: 'POST',
				headers: { 'content-type': 'application/json', cookie: fixture.cookie },
				body: JSON.stringify({ kind: 'native', path: 'sign-out', body: {} }),
			});
			expect(signedOut.status, 'browser sign-out').toBe(200);
			expect(
				await harness.database
					.select({ id: sessionTable.id })
					.from(sessionTable)
					.where(eq(sessionTable.id, browserSession.id)),
			).toEqual([]);
		},
		async selectBrowserOrganization(selected) {
			if (selected === null) {
				await harness.database
					.update(sessionTable)
					.set({ activeOrganizationId: null })
					.where(eq(sessionTable.id, browserSession.id));
				return;
			}
			const answer = await peoplePost(
				harness,
				'set-active',
				{ organizationId: selected },
				fixture.cookie,
			);
			expect(answer.status, 'browser organization switch').toBe(200);
		},
		async signIn(method, cookie) {
			const { answer, mac } = await (method === 'loopback'
				? exchangeLoopbackCode(cookie)
				: redeemDeviceCode(cookie));
			const issued = await credentials(answer, mac);
			expect(issued.claims.organization_id).toBe(organizationId);
			return {
				...mac,
				personId: issued.claims.sub,
				loginId: uuid7Schema.parse(decodeJwt(issued.accessToken).sid),
				organizationId,
				accessToken: issued.accessToken,
				refreshToken: issued.refreshToken,
			};
		},
		exchangeLoopbackCode,
		credentials,
		async storedLogin(loginId) {
			const [login] = await harness.database
				.select()
				.from(personCliLogin)
				.where(eq(personCliLogin.id, loginId));
			return login;
		},
		storedChain: (loginId) =>
			harness.database
				.select()
				.from(oauthRefreshToken)
				.where(eq(oauthRefreshToken.chainId, loginId)),
		close: () => harness.close(),
	};
}
