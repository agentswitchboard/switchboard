import {
	epochMillisecondsSchema,
	oauthClient,
	oauthRefreshToken,
	signInSchema,
	uuid7Schema,
} from '@agent-collaboration/sign-in-core';
import {
	decideDeviceLoginSchema,
	decideMachineTokenSchema,
	machineTokenClaimsSchema,
	machineTokenResponseSchema,
} from '@agent-collaboration/sign-in-core/better-auth';
import { eq, sql } from 'drizzle-orm';
import { decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { createObservedProofJwks } from '#sign-in-test-support/test-fixtures/jwks-fetch-observation';
import {
	agentAudience,
	registrationRequestId,
	startLocalAuthHarness,
	workspaceOne,
} from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { machineRefreshSigningAdvanceHeader } from '#sign-in-test-support/test-fixtures/machine-refresh-signing-clock';

useControlledSignInClock();

const routerClientId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000f0');
const machineAudience = 'https://central.example.invalid/machine';
const tokenPath = '/api/auth/oauth2/token';
const timeClaims = z.object({ iat: z.number(), exp: z.number() });
const accessReply = z.object({ access_token: z.string(), expires_in: z.number() });
type MachineTokens = z.infer<typeof machineTokenResponseSchema>;
type CentralRefusal = 'enrollmentNotActive' | 'superseded' | 'idleExpired';
type Decision =
	| { readonly kind: 'grant'; readonly offset: number; readonly lifetime: number }
	| { readonly kind: 'refuse'; readonly reason: CentralRefusal };

const healthyDecision: Decision = { kind: 'grant', offset: 0, lifetime: 3600 };
let decision: Decision = healthyDecision;
let mintBarrier: (() => Promise<void>) | undefined;
let mintCalls = 0;
let harness: Awaited<ReturnType<typeof startLocalAuthHarness>>;
let ownerToken: string;
let organizationId: string;
let milliseconds = Number(controlledSignInClock.now());
const machinesByEnrollment = new Map<string, string>();

beforeAll(async () => {
	harness = await startLocalAuthHarness({
		turnstileSecret: 'published-test',
		authenticatorClock: { now: () => epochMillisecondsSchema.parse(milliseconds) },
		machineLogin: { routerClientId, machineAudience },
		machineDecisions: async (request): Promise<Response> => {
			const input: unknown = await request.json();
			if (new URL(request.url).pathname === '/internal/device-login-decisions') {
				const approval = decideDeviceLoginSchema.parse(input);
				const enrollmentId = controlledSignInIds.nextId();
				machinesByEnrollment.set(enrollmentId, approval.machineId);
				return Response.json({
					result: 'approved',
					enrollmentId,
					label: approval.label,
					allowedWorkspaces: approval.allowedWorkspaces,
				});
			}
			const {
				clientId,
				enrollmentId,
				organizationId: decisionOrganization,
			} = decideMachineTokenSchema.parse(input);
			const machineId = machinesByEnrollment.get(enrollmentId);
			if (
				clientId !== enrollmentId ||
				decisionOrganization !== organizationId ||
				machineId === undefined
			)
				throw new Error('Unexpected enrollment decision subject');
			mintCalls += 1;
			await mintBarrier?.();
			if (decision.kind === 'refuse')
				return Response.json({ result: 'refuse', reason: { kind: decision.reason } });
			const decidedAt = Math.floor(milliseconds / 1000) + decision.offset;
			return Response.json({
				result: 'grant',
				machineId,
				enrollmentId,
				decidedAt,
				grantExpiresAt: decidedAt + decision.lifetime,
			});
		},
	});
	harness.centralProvisioning.replyWith('provisioned');
	harness.centralProvisioning.replyToPushesWith('acknowledge');
	ownerToken = await harness.ownerToken();
	organizationId = z
		.object({ organization_id: z.uuidv7() })
		.parse(decodeJwt(ownerToken)).organization_id;
	await harness.settleDeferredWork();
});

beforeEach(async () => {
	decision = healthyDecision;
	mintCalls = 0;
	// A case may sleep past the owner's browser session, which approves the next case's machine.
	await setSignInClock(Number(controlledSignInClock.now()));
});

afterAll(async () => {
	await harness?.close();
});

async function setSignInClock(nextMilliseconds: number): Promise<void> {
	milliseconds = nextMilliseconds;
	const moved = await harness.auth('/__auth-proof/set-clock', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ milliseconds }),
	});
	expect(moved.status).toBe(200);
}

function advanceSignInClock(seconds: number): Promise<void> {
	return setSignInClock(milliseconds + seconds * 1000);
}

function publicForm(body: Readonly<Record<string, string>>): RequestInit {
	return {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: '' },
		body: new URLSearchParams(body),
	};
}

async function enrollMachine(): Promise<MachineTokens> {
	const machineId = controlledSignInIds.nextId();
	// Each device uses its own test address and the same verified owner session.
	const start = await harness.authAsBrowser(
		machineId,
		'/api/auth/device/code',
		publicForm({
			client_id: routerClientId,
			machine_id: machineId,
			machine_label: 'Refresh proof device',
			organization_id: organizationId,
		}),
	);
	expect(start.status).toBe(200);
	const device = z
		.object({ user_code: z.string(), device_code: z.string() })
		.parse(await start.json());
	const verification = await harness.authAsBrowser(
		machineId,
		`/device?user_code=${encodeURIComponent(device.user_code)}`,
	);
	expect(verification.status).toBe(200);
	expect(await verification.text()).toContain('&quot;kind&quot;:&quot;review&quot;');
	const approval = await harness.authAsBrowser(machineId, '/api/auth/machine-login/approve', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: harness.issuer },
		body: JSON.stringify({ userCode: device.user_code, allowedWorkspaces: [] }),
	});
	const rejection: unknown = approval.ok ? null : await approval.clone().json();
	expect(approval.status, JSON.stringify(rejection)).toBe(200);
	return successfulTokens(
		await harness.authAsBrowser(
			machineId,
			tokenPath,
			publicForm({
				grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
				client_id: routerClientId,
				device_code: device.device_code,
			}),
		),
	);
}

function refresh(tokens: MachineTokens, advanceAfterSigning?: number): Promise<Response> {
	const request = publicForm({
		grant_type: 'refresh_token',
		client_id: tokens.machine_client_id,
		refresh_token: tokens.refresh_token,
	});
	const headers = new Headers(request.headers);
	if (advanceAfterSigning !== undefined)
		headers.set(machineRefreshSigningAdvanceHeader, String(advanceAfterSigning));
	return harness.authAsBrowser(tokens.machine_client_id, tokenPath, { ...request, headers });
}

async function successfulTokens(response: Response): Promise<MachineTokens> {
	const detail: unknown = response.ok ? null : await response.clone().json();
	expect(response.status, JSON.stringify(detail)).toBe(200);
	expect(response.headers.get('cache-control')).toBe('no-store');
	return machineTokenResponseSchema.strict().parse(await response.json());
}

async function checkedMachineClaims(
	tokens: MachineTokens,
): Promise<z.infer<typeof machineTokenClaimsSchema>> {
	const verified = await jwtVerify(
		tokens.access_token,
		createObservedProofJwks(new URL('/api/auth/jwks', harness.issuer)),
		{
			issuer: harness.issuer,
			audience: machineAudience,
			algorithms: ['EdDSA'],
			currentDate: new Date(milliseconds),
		},
	);
	expect(decodeProtectedHeader(tokens.access_token).typ).toBe('at+jwt');
	const claims = machineTokenClaimsSchema.parse(verified.payload);
	expect(claims.principal).toEqual({
		kind: 'machine',
		enrollment_id: tokens.machine_client_id,
		machine_id: machinesByEnrollment.get(tokens.machine_client_id),
	});
	expect(claims.exp - claims.iat).toBe(tokens.expires_in);
	expect(claims.exp).toBe(tokens.expires_at);
	return claims;
}

async function familyRows(
	tokens: MachineTokens,
): Promise<(typeof oauthRefreshToken.$inferSelect)[]> {
	return harness.database
		.select()
		.from(oauthRefreshToken)
		.where(eq(oauthRefreshToken.clientId, tokens.machine_client_id));
}

async function requireClientDisabled(tokens: MachineTokens, disabled: boolean): Promise<void> {
	expect(
		await harness.database
			.select({ disabled: oauthClient.disabled })
			.from(oauthClient)
			.where(eq(oauthClient.clientId, tokens.machine_client_id)),
	).toEqual([{ disabled }]);
}

async function requireRetry(response: Response): Promise<void> {
	expect(response.status).toBe(503);
	expect(response.headers.get('retry-after')).toBe('5');
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('pragma')).toBe('no-cache');
	expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
}

async function requireRefusal(response: Response, error = 'invalid_grant'): Promise<void> {
	expect(response.status).toBe(400);
	expect(await response.json()).toEqual({ error });
}

it('V6 issues hour-long machine tokens and retains the person and agent lifetimes', async (): Promise<void> => {
	const original = await enrollMachine();
	expect(original.expires_in).toBe(3600);
	await checkedMachineClaims(original);
	const rotated = await successfulTokens(await refresh(original));
	expect(rotated.expires_in).toBe(3600);
	decision = { kind: 'grant', offset: 0, lifetime: 240 };
	const shorter = await successfulTokens(await refresh(rotated));
	expect(shorter.expires_in).toBe(240);
	await checkedMachineClaims(shorter);

	const owner = ownerToken;
	const person = timeClaims.parse(decodeJwt(owner));
	expect(person.exp - person.iat).toBeGreaterThan(0);
	expect(person.exp - person.iat).toBeLessThanOrEqual(300);
	const registered = await harness.gateway(`/management/workspaces/${workspaceOne}/agents`, {
		method: 'POST',
		headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' },
		body: JSON.stringify({ requestId: registrationRequestId, persona: 'operator' }),
	});
	expect(registered.status).toBe(200);
	const { clientId, clientSecret } = z
		.object({ clientId: z.string(), clientSecret: z.string() })
		.parse(await registered.json());
	const minted = await harness.auth(tokenPath, {
		method: 'POST',
		headers: {
			authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
			'content-type': 'application/x-www-form-urlencoded',
		},
		body: new URLSearchParams({
			grant_type: 'client_credentials',
			resource: agentAudience,
			scope: 'tool-portal:agent',
		}),
	});
	expect(minted.status).toBe(200);
	const token = accessReply.parse(await minted.json());
	const agent = timeClaims.parse(decodeJwt(token.access_token));
	expect(token.expires_in).toBe(agent.exp - agent.iat);
	expect(token.expires_in).toBeGreaterThan(0);
	expect(token.expires_in).toBeLessThanOrEqual(300);
});

it('V1 tolerates Central two seconds ahead during device redemption and rotation', async (): Promise<void> => {
	decision = { kind: 'grant', offset: 2, lifetime: 3600 };
	const original = await enrollMachine();
	const rotated = await successfulTokens(await refresh(original));
	expect(rotated.refresh_token).not.toBe(original.refresh_token);
	expect(rotated.expires_in).toBe(3600);
	const claims = await checkedMachineClaims(rotated);
	expect(claims.grant_expires_at).toBe(claims.iat + 3602);
	expect((await familyRows(original)).filter((row) => row.revoked === null)).toHaveLength(1);
});

it('V2 preserves the active token on clock, signing and atomic write failures', async (): Promise<void> => {
	const original = await enrollMachine();
	const before = await familyRows(original);
	expect(before).toMatchObject([{ revoked: null }]);
	const requireUnchanged = async (): Promise<void> => {
		expect(await familyRows(original)).toEqual(before);
		await requireClientDisabled(original, false);
	};
	const requireSkewRetry = async (offset: number): Promise<void> => {
		decision = { kind: 'grant', offset, lifetime: 3600 };
		await requireRetry(await refresh(original));
		await requireUnchanged();
	};
	await requireSkewRetry(10);
	await requireSkewRetry(-61);
	decision = { kind: 'grant', offset: 0, lifetime: 1 };
	await requireRetry(await refresh(original, 1000));
	milliseconds += 1000;
	await requireUnchanged();
	decision = healthyDecision;
	const { jwks } = signInSchema;
	const keyId = z.string().parse(decodeProtectedHeader(original.access_token).kid);
	const [signingKey] = await harness.database
		.select({ privateKey: jwks.privateKey })
		.from(jwks)
		.where(eq(jwks.id, keyId));
	if (signingKey === undefined) throw new Error('Issued machine signing key is missing');
	await harness.database
		.update(jwks)
		.set({ privateKey: 'malformed-test-key' })
		.where(eq(jwks.id, keyId));
	try {
		await requireRetry(await refresh(original));
		await requireUnchanged();
	} finally {
		await harness.database.update(jwks).set(signingKey).where(eq(jwks.id, keyId));
	}
	await harness.database.run(sql`CREATE TRIGGER fail_machine_refresh_insert
		BEFORE INSERT ON oauthRefreshToken
		BEGIN SELECT RAISE(ABORT, 'forced successor insert failure'); END`);
	try {
		await requireRetry(await refresh(original));
		await requireUnchanged();
	} finally {
		await harness.database.run(sql`DROP TRIGGER fail_machine_refresh_insert`);
	}
	await checkedMachineClaims(await successfulTokens(await refresh(original)));
});

it('V2 preserves the active token when the enrollment classification read fails', async (): Promise<void> => {
	const original = await enrollMachine();
	const before = await familyRows(original);
	expect(before).toMatchObject([
		{ revoked: null, chainId: original.machine_client_id, legacyAdoptionState: null },
	]);

	// This host owns an isolated database. Restoring the table also restores its FK references.
	await harness.database.run(sql`ALTER TABLE oauthClient RENAME TO oauthClient_probe_hidden`);
	try {
		await requireRetry(await refresh(original));
		const ownerClientId = z.string().parse(harness.target.ownerFleetCliClientId);
		const ownerFailure = await harness.authAsBrowser(
			ownerClientId,
			tokenPath,
			publicForm({
				grant_type: 'refresh_token',
				client_id: ownerClientId,
				refresh_token: 'unused-test-only-credential',
			}),
		);
		// The person CLI's refresh gets the same retryable answer, so it keeps its login too.
		expect(ownerFailure.status).toBe(503);
		expect(ownerFailure.headers.get('retry-after')).toBe('5');
		expect(await ownerFailure.json()).toEqual({ error: 'temporarily_unavailable' });
	} finally {
		await harness.database.run(sql`ALTER TABLE oauthClient_probe_hidden RENAME TO oauthClient`);
	}

	expect(mintCalls).toBe(1);
	expect(await familyRows(original)).toEqual(before);
	await requireClientDisabled(original, false);
	await checkedMachineClaims(await successfulTokens(await refresh(original)));
});

it('V3 returns the committed successor and signs a fresh JWT after the Router’s 30-second timeout', async (): Promise<void> => {
	const original = await enrollMachine();
	const lost = await successfulTokens(await refresh(original));
	await advanceSignInClock(35);
	const replayed = await successfulTokens(await refresh(original));
	expect(replayed.refresh_token).toBe(lost.refresh_token);
	expect(replayed.access_token).not.toBe(lost.access_token);
	expect((await checkedMachineClaims(replayed)).iat).toBe(Math.floor(milliseconds / 1000));
	expect(mintCalls).toBe(3);
	const next = await successfulTokens(await refresh(replayed));
	expect(next.refresh_token).not.toBe(replayed.refresh_token);
});

it('V4 converges two overlapping refreshes onto one active successor', async (): Promise<void> => {
	const original = await enrollMachine();
	const barrier = Promise.withResolvers<void>();
	let arrived = 0;
	mintBarrier = async (): Promise<void> => {
		arrived += 1;
		if (arrived === 2) barrier.resolve();
		await barrier.promise;
	};
	let left: MachineTokens;
	let right: MachineTokens;
	try {
		[left, right] = await Promise.all([
			refresh(original).then(successfulTokens),
			refresh(original).then(successfulTokens),
		]);
	} finally {
		mintBarrier = undefined;
		barrier.resolve();
	}
	expect(arrived).toBe(2);
	expect(left.refresh_token).toBe(right.refresh_token);
	expect(left.refresh_token).not.toBe(original.refresh_token);
	const rows = await familyRows(original);
	expect(rows).toHaveLength(2);
	expect(rows.filter((row) => row.revoked === null)).toHaveLength(1);
	await checkedMachineClaims(await successfulTokens(await refresh(left)));
});

it('V5a answers a retry with the unused successor after hours asleep and past the predecessor’s own expiry', async (): Promise<void> => {
	const day = 24 * 60 * 60;
	const original = await enrollMachine();
	const enrolledAt = milliseconds;
	const lost = await successfulTokens(await refresh(original));
	await advanceSignInClock(12 * 60 * 60);
	const afterSleep = await successfulTokens(await refresh(original));
	expect(afterSleep.refresh_token).toBe(lost.refresh_token);
	await checkedMachineClaims(afterSleep);
	// Each replay slides the successor, so it is still live once the predecessor has expired.
	await advanceSignInClock(29 * day);
	await successfulTokens(await refresh(original));
	await advanceSignInClock(2 * day);
	const predecessor = (await familyRows(original)).find((row) => row.revoked !== null);
	expect(predecessor?.expiresAt.getTime()).toBeLessThan(milliseconds);
	const late = await successfulTokens(await refresh(original));
	expect(late.refresh_token).toBe(lost.refresh_token);
	expect(milliseconds - enrolledAt).toBeGreaterThan(31 * day * 1000);
	const next = await successfulTokens(await refresh(late));
	// The first use of the successor proves it arrived, so the older record of it is erased later.
	await successfulTokens(await refresh(next));
	const spent = (await familyRows(original)).filter((row) => row.rotationReplayResponse !== null);
	expect(spent.map((row) => row.rotationReplayResponse)).toEqual([
		expect.stringMatching(/^v1:[\w-]+$/u),
	]);
});

it('V5a ends the family once the unused successor itself has expired', async (): Promise<void> => {
	const original = await enrollMachine();
	await successfulTokens(await refresh(original));
	await advanceSignInClock(30 * 24 * 60 * 60);
	await requireRefusal(await refresh(original));
	expect(await familyRows(original)).toEqual([]);
});

it('V5b wipes the family when a predecessor is replayed after its successor was spent', async (): Promise<void> => {
	const original = await enrollMachine();
	const successor = await successfulTokens(await refresh(original));
	const latest = await successfulTokens(await refresh(successor));
	await requireRefusal(await refresh(original));
	expect(await familyRows(original)).toEqual([]);
	await requireRefusal(await refresh(latest));
});

it('V5b ends one machine’s family and leaves the same owner’s other machine refreshing', async (): Promise<void> => {
	const replayed = await enrollMachine();
	const sibling = await enrollMachine();
	await successfulTokens(await refresh(await successfulTokens(await refresh(replayed))));
	await requireRefusal(await refresh(replayed));
	expect(await familyRows(replayed)).toEqual([]);
	await checkedMachineClaims(await successfulTokens(await refresh(sibling)));
});

it.each(['enrollmentNotActive', 'superseded', 'idleExpired'] as const)(
	'V5c honors Central’s %s refusal for active and replayed credentials',
	async (reason): Promise<void> => {
		const active = await enrollMachine();
		const replayed = await enrollMachine();
		const successor = await successfulTokens(await refresh(replayed));
		decision = { kind: 'refuse', reason };
		await requireRefusal(await refresh(active));
		await requireClientDisabled(active, true);
		expect(await familyRows(active)).toMatchObject([{ revoked: null }]);
		await requireRefusal(await refresh(active), 'invalid_client');
		await requireRefusal(await refresh(replayed));
		await requireClientDisabled(replayed, true);
		expect(await familyRows(replayed)).toEqual([]);
		await requireRefusal(await refresh(successor), 'invalid_client');
	},
);
