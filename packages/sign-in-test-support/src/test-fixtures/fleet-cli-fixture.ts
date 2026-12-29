import { createHash } from 'node:crypto';

import { epochMillisecondsSchema } from '@agent-collaboration/sign-in-core';
import {
	openNodePersonLink,
	postJsonWithNodeHttp,
	requireFleetTarget,
	type FleetAdminCall,
	type FleetCliIo,
	type FleetTarget,
	type SecurityCommandRunner,
} from '@agent-collaboration/sign-in-owner-cli';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { calculateJwkThumbprint, createLocalJWKSet, decodeProtectedHeader } from 'jose';
import { expect } from 'vitest';
import { z } from 'zod';

import type { JointFixture } from '#sign-in-test-support/test-fixtures/b2e/joint-fixture';
import { startSelectedJoint } from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import type { NodeCapabilityRecordingOption } from '#sign-in-test-support/test-fixtures/node-auth-proof-host';
import { signInConfirmedPeopleBrowser } from '#sign-in-test-support/test-fixtures/people-browser-login';

export type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;
export const ownerEmail = 'owner@example.invalid';
export const initialTime = controlledSignInClock.now();

/**
 * One person link the CLI opened: the mint it posted (its credential kept only as digests and the
 * proof key's thumbprint) and the dial it made with the answered token (the token's claims only),
 * so a test can compare links without holding a token.
 */
export interface PersonLinkOpening {
	/** The dial: central's own route. */
	readonly url: URL;
	/** The mint the token came from: sign-in's CLI mint route. */
	readonly mintUrl: URL | null;
	readonly accessTokenSha256: string | null;
	readonly proofSha256: string | null;
	readonly proofJwkThumbprint: string | null;
	/** The subprotocol entries offered, the bearer shown as `bearer.<token>`. */
	readonly protocols: readonly string[];
	readonly bearerClaims: unknown;
	readonly opened: boolean;
}

export interface FleetFixture {
	readonly harness: Harness;
	readonly target: FleetTarget;
	readonly cookie: string;
	readonly io: FleetCliIo;
	/** Every request the CLI made (its fetches and its mint posts), with its exact body bytes. */
	readonly sent: { readonly url: URL; readonly headers: Headers; readonly body: string }[];
	/** Every person link the CLI opened, in order. */
	readonly links: PersonLinkOpening[];
	readonly browserVisits: () => number;
	readonly setTime: (milliseconds: number) => Promise<void>;
}

/**
 * The fleet CLI's injected I/O against a running harness: real fetch to the issuer, every
 * request recorded with its exact body, and a "browser" that follows the printed
 * authorization with the person's own cookie and delivers the code to the CLI's loopback.
 */
export function fleetCliIoFor(props: {
	readonly harness: Harness;
	readonly cookie: string;
	readonly now: () => number;
	readonly sent: FleetFixture['sent'][number][];
	readonly links?: PersonLinkOpening[];
	readonly onBrowserVisit?: () => void;
}): FleetCliIo {
	const capabilities = createWebSignInCapabilities({
		now: () => epochMillisecondsSchema.parse(props.now()),
	});
	let lastMint: { readonly url: URL; readonly headers: Headers } | null = null;
	return {
		now: props.now,
		nextId: () => capabilities.ids.nextId(),
		crypto: capabilities.crypto,
		async postJson(url, init) {
			const headers = new Headers(init.headers);
			props.sent.push({ url: new URL(url), headers, body: init.body });
			lastMint = { url: new URL(url), headers };
			return postJsonWithNodeHttp(url, init);
		},
		openPersonLink: async (link) => {
			const connection = await openNodePersonLink(link);
			props.links?.push(await personLinkOpening(link, lastMint, connection.kind === 'open'));
			return connection;
		},
		async fetch(input, init) {
			props.sent.push({
				url: new URL(String(input)),
				headers: new Headers(init?.headers),
				body: typeof init?.body === 'string' ? init.body : '',
			});
			return fetch(input, init);
		},
		async browser(url) {
			props.onBrowserVisit?.();
			const authorization = new URL(new URL(url).searchParams.get('authorize') ?? 'invalid:');
			const authorized = await props.harness.auth(
				`${authorization.pathname}${authorization.search}`,
				{ headers: { cookie: props.cookie, 'sec-fetch-mode': 'navigate', accept: 'text/html' } },
			);
			const location = authorized.headers.get('location');
			if (location === null)
				throw new Error(`Authorization gave no redirect (${authorized.status})`);
			await fetch(location);
		},
	};
}

/** One link's credential, kept as digests and the proof key's thumbprint, never the bytes. */
async function personLinkOpening(
	link: { readonly url: string; readonly protocols: readonly string[] },
	mint: { readonly url: URL; readonly headers: Headers } | null,
	opened: boolean,
): Promise<PersonLinkOpening> {
	const accessToken = /^DPoP ([^\s]+)$/u.exec(mint?.headers.get('authorization') ?? '')?.[1];
	const proof = mint?.headers.get('dpop') ?? null;
	const jwk = proof === null ? undefined : decodeProtectedHeader(proof).jwk;
	const bearer = link.protocols.find((entry) => entry.startsWith('bearer.'));
	return {
		url: new URL(link.url),
		mintUrl: mint?.url ?? null,
		accessTokenSha256: accessToken === undefined ? null : sha256(accessToken),
		proofSha256: proof === null ? null : sha256(proof),
		proofJwkThumbprint: jwk === undefined ? null : await calculateJwkThumbprint(jwk, 'sha256'),
		protocols: link.protocols.map((entry) =>
			entry.startsWith('bearer.') ? 'bearer.<token>' : entry,
		),
		bearerClaims:
			bearer === undefined
				? null
				: z
						.record(z.string(), z.unknown())
						.parse(
							JSON.parse(
								Buffer.from(
									bearer.slice('bearer.'.length).split('.')[1] ?? '',
									'base64url',
								).toString('utf8'),
							),
						),
		opened,
	};
}

/**
 * The owner signs in through the real provider callback, sets up the organization and runs the
 * bootstrap on an already started harness; the CLI's I/O then follows printed authorizations
 * with the owner's cookie.
 */
async function prepareFleetOwner(props: {
	readonly harness: Harness;
	readonly now: () => number;
	readonly moveClocks: (milliseconds: number) => Promise<void>;
}): Promise<FleetFixture> {
	const { harness } = props;
	await signInConfirmedPeopleBrowser({ harness, email: ownerEmail });
	const organizationId = await ensureLocalOwnerOrganization({
		auth: harness.auth,
		database: harness.database,
	});
	expect(
		(
			await harness.auth('/api/auth/owner/bootstrap', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{}',
			})
		).status,
	).toBe(200);
	await harness.settleDeferredWork();
	const cookie = harness.cookie();
	const sent: FleetFixture['sent'] = [];
	const links: PersonLinkOpening[] = [];
	let visits = 0;
	const io = fleetCliIoFor({
		harness,
		cookie,
		now: props.now,
		sent,
		links,
		onBrowserVisit: () => {
			visits += 1;
		},
	});
	return {
		harness,
		target: requireFleetTarget({ ...harness.target, organizationId }),
		cookie,
		io,
		sent,
		links,
		browserVisits: () => visits,
		setTime: props.moveClocks,
	};
}

export async function setupFleetCli(
	machineLogin?: NonNullable<Parameters<typeof startLocalAuthHarness>[0]>['machineLogin'],
): Promise<FleetFixture> {
	let now = initialTime;
	const harness = await startLocalAuthHarness({
		...(machineLogin ? { machineLogin } : {}),
		turnstileSecret: 'published-test',
		authenticatorClock: { now: () => epochMillisecondsSchema.parse(now) },
	});
	try {
		return await prepareFleetOwner({
			harness,
			now: () => now,
			async moveClocks(milliseconds): Promise<void> {
				const response = await harness.auth('/__auth-proof/set-clock', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ milliseconds }),
				});
				expect(response.status).toBe(200);
				now = epochMillisecondsSchema.parse(milliseconds);
			},
		});
	} catch (error) {
		await harness.close();
		throw error;
	}
}

/** The CLI fixture over a B2e pairing: the selected sign-in host with real central behind it. */
export interface JointFleetFixture extends FleetFixture {
	readonly joint: JointFixture;
}

/**
 * The same owner and CLI on the B2e pairing this run selected, so every person link reaches real
 * central. `setTime` moves sign-in's clock and central's together. Close with `joint.close()`.
 */
export async function setupJointFleetCli(
	options: {
		/** Node only: record the in-process sign-in host's crypto, clock, IDs and central calls. */
		readonly nodeCapabilityRecording?: NodeCapabilityRecordingOption;
	} = {},
): Promise<JointFleetFixture> {
	let now = initialTime;
	const joint = await startSelectedJoint({
		authenticatorClock: { now: () => epochMillisecondsSchema.parse(now) },
		...(options.nodeCapabilityRecording === undefined
			? {}
			: { nodeCapabilityRecording: options.nodeCapabilityRecording }),
	});
	try {
		const fixture = await prepareFleetOwner({
			harness: joint.harness,
			now: () => now,
			async moveClocks(milliseconds): Promise<void> {
				await joint.setJointTime(milliseconds);
				now = epochMillisecondsSchema.parse(milliseconds);
			},
		});
		return { ...fixture, joint };
	} catch (error) {
		await joint.close();
		throw error;
	}
}

export function createRequest(
	_fixture: FleetFixture,
	name = 'research',
): FleetAdminCall<'createOrganizationWorkspace'> {
	return {
		call: 'createOrganizationWorkspace',
		body: { operationId: createWebSignInCapabilities().ids.nextId(), name, description: '' },
	};
}
export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
export async function publicKeys(harness: Harness): Promise<ReturnType<typeof createLocalJWKSet>> {
	return createLocalJWKSet(
		z
			.object({ keys: z.array(z.looseObject({ kty: z.string() })) })
			.parse(await (await harness.auth('/api/auth/jwks')).json()),
	);
}

/**
 * A stand-in for `/usr/bin/security` over one in-memory keychain shared by several CLI
 * processes. It reads `-i` commands with the real tool's double-quote words; the real tool is
 * proven by the darwin host-lane Keychain test.
 */
export function fakeSecurityRunner(): SecurityCommandRunner {
	const items = new Map<string, string>();
	const option = (list: readonly string[], flag: string): string =>
		list[list.indexOf(flag) + 1] ?? '';
	return async ({ args, stdin }) => {
		if (args[0] === '-i') {
			const words = [...(stdin ?? '').matchAll(/"([^"]*)"|(\S+)/gu)].map(
				(match) => match[1] ?? match[2] ?? '',
			);
			if (words[0] !== 'add-generic-password') return { exitCode: 1, stdout: '' };
			items.set(`${option(words, '-s')}\n${option(words, '-a')}`, option(words, '-w'));
			return { exitCode: 0, stdout: '' };
		}
		const key = `${option(args, '-s')}\n${option(args, '-a')}`;
		if (args[0] === 'find-generic-password') {
			const value = items.get(key);
			return value === undefined
				? { exitCode: 44, stdout: '' }
				: { exitCode: 0, stdout: `${value}\n` };
		}
		if (args[0] === 'delete-generic-password')
			return { exitCode: items.delete(key) ? 0 : 44, stdout: '' };
		return { exitCode: 1, stdout: '' };
	};
}
