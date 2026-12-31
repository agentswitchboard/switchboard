import { createHash } from 'node:crypto';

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
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { and, eq, sql } from 'drizzle-orm';
import { decodeJwt, jwtVerify } from 'jose';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	boundShrinking,
	fuzzCasesOverride,
	fuzzSeed,
	fuzzSettings,
} from '#sign-in-test-support/fuzz/fuzz-settings';
import {
	classifyMachineRefresh,
	machineRefreshLifetimeSec,
	recordMachineRefreshRefusal,
	recordMachineRefreshReplay,
	recordMachineRefreshRotation,
	type CentralRevocation,
	type MachineRefreshAttempt,
	type MachineRefreshOutcome,
	type MachineRefreshStateModel,
	type RetiredMachineRefreshToken,
} from '#sign-in-test-support/fuzz/machine-refresh-state-model';
import { createReachTracker, type ReachTracker } from '#sign-in-test-support/fuzz/reach-assertions';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { createObservedProofJwks } from '#sign-in-test-support/test-fixtures/jwks-fetch-observation';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';

useControlledSignInClock();

const routerClientId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000f1');
const machineAudience = 'https://central.example.invalid/machine';
const tokenPath = '/api/auth/oauth2/token';
const initialNowSec = Math.floor(controlledSignInClock.now() / 1000);
const healthyGrant: MachineRefreshAttempt = {
	skewSec: 0,
	lifetimeSec: 3600,
	faultKind: { kind: 'none' },
};
const revocationReasons: readonly CentralRevocation[] = [
	'enrollmentNotActive',
	'superseded',
	'idleExpired',
];
const unknownToken = 'fixture-only-unissued-refresh-token';

type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;
type RefreshRow = typeof oauthRefreshToken.$inferSelect;

const requiredOutcomes = [
	'replayAfter30s',
	'replayAfter12h',
	'replayPastPredecessorExpiry',
	'expiredSuccessorReuse',
	'spentSuccessorReuse',
	'concurrentRace',
	'preClassificationFault',
	'commitFault',
	'signingFault',
	'replayCommitFault',
	'replaySigningFault',
	'centralUnavailable',
	'activeRevocation',
	'replayRevocation',
	'skewPlus5Pass',
	'skewPlus6Retry',
	'skewMinus60Pass',
	'skewMinus61Retry',
] as const;
type RefreshOutcomeBucket = (typeof requiredOutcomes)[number];
type SequenceCoverage = ReachTracker<RefreshOutcomeBucket>;

const retryFaultCoverage = {
	none: undefined,
	classification: 'preClassificationFault',
	commit: 'commitFault',
	signing: 'signingFault',
	unavailable: 'centralUnavailable',
	revoked: undefined,
} satisfies Record<MachineRefreshAttempt['faultKind']['kind'], RefreshOutcomeBucket | undefined>;

const activeSkewBoundaries = [
	{ skewSec: 5, outcome: 'rotate', bucket: 'skewPlus5Pass' },
	{ skewSec: 6, outcome: 'retry', bucket: 'skewPlus6Retry' },
	{ skewSec: -60, outcome: 'rotate', bucket: 'skewMinus60Pass' },
	{ skewSec: -61, outcome: 'retry', bucket: 'skewMinus61Retry' },
] as const;

interface SequenceState {
	model: MachineRefreshStateModel;
	readonly userId: string;
	signingKeyId: string;
	readonly coverage: SequenceCoverage;
}

interface VerifiedTokens {
	readonly refreshToken: string;
	readonly signingKeyId: string;
	readonly userId: string;
}

let harness: Harness;
let organizationId: string;
let ownerCookie: string;
let nowSec = initialNowSec;
let centralGrant = healthyGrant;
let refreshBarrier: (() => Promise<void>) | undefined;
/**
 * One remote key set per lifecycle: the JWKS route shares the host's 300-per-minute request budget,
 * and a fresh set per token response spends it on refetching the same key until the host answers
 * 429. A signing key the cached set does not hold still triggers jose's refetch or a failure.
 */
let proofJwks: ReturnType<typeof createObservedProofJwks> | undefined;
const machinesByEnrollment = new Map<string, string>();
const centralRefusals: CentralRevocation[] = [];

async function decideAtCentral(request: Request): Promise<Response> {
	const input: unknown = await request.json();
	if (new URL(request.url).pathname === '/internal/device-login-decisions') {
		const approval = decideDeviceLoginSchema.parse(input);
		expect(approval.organizationId).toBe(organizationId);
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
		organizationId: decidedOrganization,
	} = decideMachineTokenSchema.parse(input);
	const machineId = machinesByEnrollment.get(enrollmentId);
	if (
		clientId !== enrollmentId ||
		decidedOrganization !== organizationId ||
		machineId === undefined
	)
		throw new Error('Unexpected machine decision subject');
	const { skewSec, lifetimeSec, faultKind } = centralGrant;
	await refreshBarrier?.();
	if (faultKind.kind === 'unavailable') return new Response(null, { status: 503 });
	if (faultKind.kind === 'revoked') {
		centralRefusals.push(faultKind.reason);
		return Response.json({ result: 'refuse', reason: { kind: faultKind.reason } });
	}
	const decidedAt = nowSec + skewSec;
	return Response.json({
		result: 'grant',
		machineId,
		enrollmentId,
		decidedAt,
		grantExpiresAt: decidedAt + lifetimeSec,
	});
}

beforeAll(async () => {
	harness = await startLocalAuthHarness({
		turnstileSecret: 'published-test',
		authenticatorClock: { now: () => epochMillisecondsSchema.parse(nowSec * 1000) },
		machineLogin: { routerClientId, machineAudience },
		machineDecisions: decideAtCentral,
	});
	harness.centralProvisioning.replyWith('provisioned');
	harness.centralProvisioning.replyToPushesWith('acknowledge');
	organizationId = z
		.object({ organization_id: z.uuidv7() })
		.parse(decodeJwt(await harness.ownerToken())).organization_id;
	ownerCookie = harness.cookie();
	await harness.settleDeferredWork();
});

afterAll(async () => {
	await harness?.close();
});

async function setClock(seconds: number): Promise<void> {
	const milliseconds = seconds * 1000;
	const response = await harness.auth('/__auth-proof/set-clock', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ milliseconds }),
	});
	expect(response.status, 'controlled host clock').toBe(200);
	vi.setSystemTime(milliseconds);
	nowSec = seconds;
}

async function advanceClock(state: SequenceState, seconds: number): Promise<void> {
	await setClock(state.model.nowSec + seconds);
	state.model = { ...state.model, nowSec };
}

function publicForm(fields: Readonly<Record<string, string>>): RequestInit {
	return {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: '' },
		body: new URLSearchParams(fields),
	};
}

async function verifiedTokens(
	response: Response,
	expected: Pick<MachineRefreshStateModel, 'enrollmentId' | 'machineId' | 'nowSec'> & {
		readonly ttlSec: number;
	},
): Promise<VerifiedTokens> {
	const error = response.ok
		? undefined
		: z.object({ error: z.string() }).safeParse(await response.clone().json());
	expect(response.status, error?.data?.error ?? 'machine token response').toBe(200);
	expect(response.headers.get('cache-control')).toBe('no-store');
	const tokens = machineTokenResponseSchema.strict().parse(await response.json());
	const currentDate = vi.getMockedSystemTime();
	if (currentDate === null) throw new Error('JWT verification needs the controlled clock');
	if (proofJwks === undefined) throw new Error('JWT verification needs a lifecycle key set');
	const verified = await jwtVerify(tokens.access_token, proofJwks, {
		issuer: harness.issuer,
		audience: machineAudience,
		algorithms: ['EdDSA'],
		currentDate,
	});
	expect(verified.protectedHeader.typ).toBe('at+jwt');
	const claims = machineTokenClaimsSchema.parse(verified.payload);
	expect(claims.principal).toEqual({
		kind: 'machine',
		enrollment_id: expected.enrollmentId,
		machine_id: expected.machineId,
	});
	expect(tokens.machine_client_id).toBe(expected.enrollmentId);
	expect(claims.organization_id).toBe(organizationId);
	expect(claims.iat).toBe(expected.nowSec);
	const ttl = claims.exp - claims.iat;
	expect(ttl).toBeGreaterThanOrEqual(1);
	expect(ttl).toBeLessThanOrEqual(3600);
	expect(ttl).toBe(expected.ttlSec);
	expect(tokens.expires_in).toBe(ttl);
	expect(tokens.expires_at).toBe(claims.exp);
	return {
		refreshToken: tokens.refresh_token,
		signingKeyId: z.string().parse(verified.protectedHeader.kid),
		userId: claims.sub,
	};
}

async function enrollMachine(coverage: SequenceCoverage): Promise<SequenceState> {
	const machineId = controlledSignInIds.nextId();
	const started = await harness.authAsBrowser(
		machineId,
		'/api/auth/device/code',
		publicForm({
			client_id: routerClientId,
			machine_id: machineId,
			machine_label: 'Machine refresh sequence',
			organization_id: organizationId,
		}),
	);
	expect(started.status, 'start device code').toBe(200);
	const device = z
		.object({ device_code: z.string(), user_code: z.string() })
		.parse(await started.json());
	const reviewed = await harness.authAsBrowser(
		machineId,
		`/device?user_code=${encodeURIComponent(device.user_code)}`,
		{ headers: { cookie: ownerCookie } },
	);
	expect(reviewed.status, 'review device code').toBe(200);
	expect(await reviewed.text()).toContain('&quot;kind&quot;:&quot;review&quot;');
	const approved = await harness.authAsBrowser(machineId, '/api/auth/machine-login/approve', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: harness.issuer, cookie: ownerCookie },
		body: JSON.stringify({ userCode: device.user_code, allowedWorkspaces: [] }),
	});
	expect(approved.status, 'approve device code').toBe(200);
	const { enrollmentId } = z.object({ enrollmentId: uuid7Schema }).parse(await approved.json());
	const response = await harness.authAsBrowser(
		machineId,
		tokenPath,
		publicForm({
			grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
			client_id: routerClientId,
			device_code: device.device_code,
		}),
	);
	const tokens = await verifiedTokens(response, { enrollmentId, machineId, nowSec, ttlSec: 3600 });
	return {
		model: {
			enrollmentId,
			machineId,
			nowSec,
			activeToken: tokens.refreshToken,
			activeExpiresAtSec: nowSec + machineRefreshLifetimeSec,
			retiredTokens: [],
			clientDisabled: false,
			familyWiped: false,
		},
		userId: tokens.userId,
		signingKeyId: tokens.signingKeyId,
		coverage,
	};
}

async function initializeSequence(coverage: SequenceCoverage): Promise<SequenceState> {
	await setClock(initialNowSec);
	machinesByEnrollment.clear();
	proofJwks = createObservedProofJwks(new URL('/api/auth/jwks', harness.issuer));
	return enrollMachine(coverage);
}

function refresh(model: MachineRefreshStateModel, token: string): Promise<Response> {
	return harness.authAsBrowser(
		model.machineId,
		tokenPath,
		publicForm({
			grant_type: 'refresh_token',
			client_id: model.enrollmentId,
			refresh_token: token,
		}),
	);
}

async function requireRefusal(
	response: Response,
	error: 'invalid_grant' | 'invalid_client',
): Promise<void> {
	expect(response.status, error).toBe(400);
	expect(await response.json()).toEqual({ error });
}

function digest(token: string): string {
	return createHash('sha256').update(token).digest('base64url');
}

function assertRetiredRow(
	rows: readonly RefreshRow[],
	retired: RetiredMachineRefreshToken,
	isLatest: boolean,
): void {
	const row = rows.find((candidate) => candidate.token === digest(retired.token));
	expect(row?.revoked?.getTime(), 'predecessor revoked on commit').toBe(
		retired.rotatedAtSec * 1000,
	);
	expect(row?.rotatedAt?.getTime(), 'predecessor rotated on commit').toBe(
		retired.rotatedAtSec * 1000,
	);
	// Only the latest predecessor still names an unused successor; older records are erased.
	expect(row?.rotationReplayExpiresAt?.getTime(), 'replay record lifetime').toBe(
		isLatest ? (retired.rotatedAtSec + machineRefreshLifetimeSec) * 1000 : undefined,
	);
	expect(Boolean(row?.rotationReplayResponse), 'committed replay envelope').toBe(isLatest);
}

async function assertStoredFamily({ model, userId }: SequenceState): Promise<void> {
	const rows = await harness.database
		.select()
		.from(oauthRefreshToken)
		.where(
			and(eq(oauthRefreshToken.clientId, model.enrollmentId), eq(oauthRefreshToken.userId, userId)),
		);
	const clients = await harness.database
		.select({ disabled: oauthClient.disabled })
		.from(oauthClient)
		.where(eq(oauthClient.clientId, model.enrollmentId));
	expect(clients).toEqual([{ disabled: model.clientDisabled }]);
	if (model.familyWiped) {
		expect(rows).toHaveLength(0);
		return;
	}
	expect(rows).toHaveLength(model.retiredTokens.length + 1);
	const active = rows.filter((row) => row.revoked === null);
	expect(active).toHaveLength(1);
	expect(
		model.activeToken !== null && active[0]?.token === digest(model.activeToken),
		'committed active credential matches model',
	).toBe(true);
	expect(active[0]?.expiresAt.getTime(), 'active credential expiry').toBe(
		model.activeExpiresAtSec * 1000,
	);
	for (const retired of model.retiredTokens)
		assertRetiredRow(rows, retired, retired === model.retiredTokens.at(-1));
}

async function withInjectedFault(
	state: SequenceState,
	token: string,
	fault: MachineRefreshAttempt['faultKind'],
): Promise<Response> {
	switch (fault.kind) {
		case 'classification':
			await harness.database.run(sql`ALTER TABLE oauthClient RENAME TO oauthClient_hegel_hidden`);
			try {
				return await refresh(state.model, token);
			} finally {
				await harness.database.run(sql`ALTER TABLE oauthClient_hegel_hidden RENAME TO oauthClient`);
			}
		case 'commit':
			await harness.database.run(sql`CREATE TRIGGER hegel_fail_machine_refresh_insert
				BEFORE INSERT ON oauthRefreshToken
				BEGIN SELECT RAISE(ABORT, 'forced successor insert failure'); END`);
			// A replay inserts nothing: its one write moves the unused successor's expiry.
			await harness.database.run(sql`CREATE TRIGGER hegel_fail_machine_refresh_slide
				BEFORE UPDATE ON oauthRefreshToken WHEN NEW.revoked IS NULL
				BEGIN SELECT RAISE(ABORT, 'forced successor slide failure'); END`);
			try {
				return await refresh(state.model, token);
			} finally {
				await harness.database.run(sql`DROP TRIGGER hegel_fail_machine_refresh_insert`);
				await harness.database.run(sql`DROP TRIGGER hegel_fail_machine_refresh_slide`);
			}
		case 'signing': {
			const { jwks } = signInSchema;
			const key = eq(jwks.id, state.signingKeyId);
			const [original] = await harness.database
				.select({ privateKey: jwks.privateKey })
				.from(jwks)
				.where(key);
			if (original === undefined) throw new Error('Issued machine signing key is missing');
			await harness.database.update(jwks).set({ privateKey: 'malformed-test-key' }).where(key);
			try {
				return await refresh(state.model, token);
			} finally {
				await harness.database.update(jwks).set(original).where(key);
			}
		}
		case 'none':
		case 'revoked':
		case 'unavailable':
			return refresh(state.model, token);
	}
	return fault satisfies never;
}

async function checkRefreshOutcome(
	state: SequenceState,
	token: string,
	outcome: MachineRefreshOutcome,
	response: Response,
): Promise<void> {
	switch (outcome.kind) {
		case 'rotate':
		case 'converge': {
			const tokens = await verifiedTokens(response, { ...state.model, ttlSec: outcome.ttlSec });
			expect(tokens.userId).toBe(state.userId);
			state.signingKeyId = tokens.signingKeyId;
			if (outcome.kind === 'converge') {
				expect(
					tokens.refreshToken === outcome.successorToken,
					'replay returns the committed successor',
				).toBe(true);
				state.model = recordMachineRefreshReplay(state.model);
			} else {
				expect(tokens.refreshToken !== token, 'rotation changes the credential').toBe(true);
				state.model = recordMachineRefreshRotation(state.model, token, tokens.refreshToken);
			}
			return;
		}
		case 'retry':
			expect(response.status, 'machine refresh must remain retryable').toBe(503);
			expect(response.headers.get('retry-after')).toBe('5');
			expect(response.headers.get('cache-control')).toBe('no-store');
			expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
			return;
		case 'unknown-token':
		case 'expired-token':
		case 'disabled-client':
			await requireRefusal(
				response,
				outcome.kind === 'disabled-client' ? 'invalid_client' : 'invalid_grant',
			);
			return;
		case 'reuse':
		case 'revoked': {
			const previousActive = activeToken(state);
			await requireRefusal(response, 'invalid_grant');
			if (outcome.kind === 'revoked') {
				// V5c projects a flat public OAuth error. Central supplies the specific reason.
				expect(centralRefusals).toEqual([outcome.reason]);
			}
			state.model = recordMachineRefreshRefusal(
				state.model,
				outcome.kind === 'reuse' ? 'wipe' : outcome.wipeFamily ? 'disable-and-wipe' : 'disable',
			);
			await assertStoredFamily(state);
			await runRefresh(state, previousActive, healthyGrant);
		}
	}
}

async function runRefresh(
	state: SequenceState,
	token: string,
	attempt: MachineRefreshAttempt,
): Promise<MachineRefreshOutcome> {
	const presentedActive = state.model.activeToken === token;
	const outcome = classifyMachineRefresh(state.model, token, attempt);
	centralGrant = attempt;
	centralRefusals.length = 0;
	try {
		const response = await withInjectedFault(state, token, attempt.faultKind);
		await checkRefreshOutcome(state, token, outcome, response);
		const coverage = state.coverage;
		if (outcome.kind === 'revoked') {
			coverage.mark(outcome.wipeFamily ? 'replayRevocation' : 'activeRevocation');
		}
		const faultBucket = retryFaultCoverage[attempt.faultKind.kind];
		if (outcome.kind === 'retry' && faultBucket !== undefined) coverage.mark(faultBucket);
		if (outcome.kind === 'retry' && !presentedActive) {
			if (attempt.faultKind.kind === 'commit') coverage.mark('replayCommitFault');
			if (attempt.faultKind.kind === 'signing') coverage.mark('replaySigningFault');
		}
		if (presentedActive && attempt.faultKind.kind === 'none') {
			const boundary = activeSkewBoundaries.find(
				(entry) => entry.skewSec === attempt.skewSec && entry.outcome === outcome.kind,
			);
			if (boundary !== undefined) coverage.mark(boundary.bucket);
		}
		return outcome;
	} finally {
		centralGrant = healthyGrant;
	}
}

async function replayRetiredToken(
	state: SequenceState,
	retired: RetiredMachineRefreshToken,
	attempt: MachineRefreshAttempt,
): Promise<void> {
	const age = state.model.nowSec - retired.rotatedAtSec;
	const hasActiveSuccessor = retired.successorToken === state.model.activeToken;
	const successorExpired = state.model.nowSec >= state.model.activeExpiresAtSec;
	const outcome = await runRefresh(state, retired.token, attempt);
	if (outcome.kind === 'converge') {
		if (age > 30 && age <= 3600) state.coverage.mark('replayAfter30s');
		if (age >= 43_200) state.coverage.mark('replayAfter12h');
		// The predecessor was issued no later than its rotation, so it has expired by now.
		if (age >= machineRefreshLifetimeSec) state.coverage.mark('replayPastPredecessorExpiry');
	}
	if (outcome.kind === 'reuse')
		state.coverage.mark(
			hasActiveSuccessor && successorExpired ? 'expiredSuccessorReuse' : 'spentSuccessorReuse',
		);
}

async function rotateForReplay(state: SequenceState): Promise<RetiredMachineRefreshToken> {
	const predecessor = activeToken(state);
	await runRefresh(state, predecessor, healthyGrant);
	await assertStoredFamily(state);
	const retired = state.model.retiredTokens.at(-1);
	if (retired?.token !== predecessor)
		throw new Error('Rotation did not retire the presented token');
	return retired;
}

async function replayDroppedResponse(
	state: SequenceState,
	delay: number,
	attempt: MachineRefreshAttempt,
): Promise<void> {
	const retired = await rotateForReplay(state);
	await advanceClock(state, delay);
	await replayRetiredToken(state, retired, attempt);
}

/** The client asks again while the successor lives, then once more after its own token expired. */
async function replayPastPredecessorExpiry(state: SequenceState): Promise<void> {
	const day = 24 * 60 * 60;
	const retired = await rotateForReplay(state);
	await advanceClock(state, machineRefreshLifetimeSec - day);
	await replayRetiredToken(state, retired, healthyGrant);
	await assertStoredFamily(state);
	await advanceClock(state, 2 * day);
	await replayRetiredToken(state, retired, healthyGrant);
}

async function replaySpentSuccessor(state: SequenceState, delay: number): Promise<void> {
	const retired = await rotateForReplay(state);
	await rotateForReplay(state);
	await advanceClock(state, delay);
	await replayRetiredToken(state, retired, healthyGrant);
}

function activeToken(state: SequenceState): string {
	if (state.model.activeToken === null) throw new Error('Sequence has no active machine token');
	return state.model.activeToken;
}

function isLive(state: SequenceState): boolean {
	const { clientDisabled, familyWiped, activeExpiresAtSec } = state.model;
	return !clientDisabled && !familyWiped && state.model.nowSec < activeExpiresAtSec;
}

/**
 * A reuse or revocation ends the enrolled lifecycle. Re-enrolling here, inside the next rule that
 * needs a live machine, keeps the rest of the sequence generating outcomes instead of rejecting
 * every step until the swarm happens to enable a separate re-enroll rule.
 */
async function ensureLiveEnrollment(testCase: hegel.TestCase, state: SequenceState): Promise<void> {
	if (isLive(state)) return;
	testCase.note('Re-enrolling after the previous lifecycle ended');
	// The next machine starts at the owner's sign-in time, whose session approves it.
	await setClock(initialNowSec);
	const enrolled = await enrollMachine(state.coverage);
	await assertStoredFamily(state);
	expect(enrolled.model.enrollmentId).not.toBe(state.model.enrollmentId);
	expect(enrolled.model.machineId).not.toBe(state.model.machineId);
	expect(enrolled.userId).toBe(state.userId);
	state.model = enrolled.model;
	state.signingKeyId = enrolled.signingKeyId;
}

async function raceRefreshes(state: SequenceState): Promise<void> {
	const predecessor = activeToken(state);
	const release = Promise.withResolvers<void>();
	let arrivals = 0;
	refreshBarrier = async (): Promise<void> => {
		arrivals += 1;
		if (arrivals === 2) release.resolve();
		await release.promise;
	};
	try {
		// An early response releases its peer so a missed Central arrival fails explicitly.
		const [left, right] = await Promise.all([
			refresh(state.model, predecessor).finally(release.resolve),
			refresh(state.model, predecessor).finally(release.resolve),
		]);
		expect(arrivals).toBe(2);
		const winner = await verifiedTokens(left, { ...state.model, ttlSec: 3600 });
		const peer = await verifiedTokens(right, { ...state.model, ttlSec: 3600 });
		expect(winner.userId).toBe(state.userId);
		expect(peer.userId).toBe(state.userId);
		expect(winner.refreshToken !== predecessor, 'race rotates the credential').toBe(true);
		expect(
			peer.refreshToken === winner.refreshToken,
			'both racers receive one committed successor',
		).toBe(true);
		state.model = recordMachineRefreshRotation(state.model, predecessor, winner.refreshToken);
		state.signingKeyId = winner.signingKeyId;
		state.coverage.mark('concurrentRace');
	} finally {
		refreshBarrier = undefined;
		release.resolve();
	}
}

const replayGrants = [
	healthyGrant,
	{ ...healthyGrant, skewSec: 2 },
	{ ...healthyGrant, skewSec: 10 },
	{ ...healthyGrant, faultKind: { kind: 'unavailable' } },
	{ ...healthyGrant, faultKind: { kind: 'commit' } },
	{ ...healthyGrant, faultKind: { kind: 'signing' } },
] satisfies readonly MachineRefreshAttempt[];

function revocationAttempt(reason: CentralRevocation): MachineRefreshAttempt {
	return { ...healthyGrant, faultKind: { kind: 'revoked', reason } };
}

/** Drawn by scale first, so a machine that slept for hours is half of the draws. */
const replayDelay = generators.oneOf(
	generators.sampledFrom([0, 31, 35, 300, 301, 3600]),
	generators.sampledFrom([43_200, machineRefreshLifetimeSec - 1, machineRefreshLifetimeSec]),
);

function drawReplayAttempt(testCase: hegel.TestCase): MachineRefreshAttempt {
	const mode = testCase.draw(generators.sampledFrom([...replayGrants, 'revoke'] as const));
	if (mode !== 'revoke') return mode;
	return revocationAttempt(testCase.draw(generators.sampledFrom(revocationReasons)));
}

const machine: hegel.stateful.StateMachine<SequenceState> = {
	rules: {
		'advance-clock': async (testCase, state): Promise<void> => {
			const delta = testCase.draw(
				generators.sampledFrom([0, 1, 5, 30, 35, 150, 299, 300, 301, 3600]),
			);
			await advanceClock(state, delta);
		},
		'refresh-normal': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			const lifetimeSec = testCase.draw(generators.sampledFrom([60, 300, 1800, 3600]));
			await runRefresh(state, activeToken(state), { ...healthyGrant, lifetimeSec });
		},
		'refresh-clock-skew': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			const skewSec = testCase.draw(
				generators.sampledFrom([-70, -61, -60, -10, -5, -1, 0, 1, 2, 5, 6, 10]),
			);
			const lifetimeSec = testCase.draw(generators.sampledFrom([60, 3600]));
			await runRefresh(state, activeToken(state), { ...healthyGrant, lifetimeSec, skewSec });
		},
		// The four acceptance edges get their own rule: inside the wider skew draw each is one value of
		// twelve, and -60 only passes when the grant outlives the skew (lifetime above 60 seconds).
		'refresh-at-skew-boundary': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			const { skewSec } = testCase.draw(generators.sampledFrom(activeSkewBoundaries));
			const lifetimeSec = testCase.draw(generators.sampledFrom([300, 1800, 3600]));
			await runRefresh(state, activeToken(state), { ...healthyGrant, lifetimeSec, skewSec });
		},
		'dropped-response-replay': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			const delay = testCase.draw(replayDelay);
			await replayDroppedResponse(state, delay, drawReplayAttempt(testCase));
		},
		'replay-past-predecessor-expiry': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			await replayPastPredecessorExpiry(state);
		},
		// Its own rule: as one draw of the delay above, a short run can miss the expired side entirely.
		'replay-after-successor-expiry': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			const lateness = testCase.draw(generators.sampledFrom([0, 1, 3600]));
			await replayDroppedResponse(state, machineRefreshLifetimeSec + lateness, healthyGrant);
		},
		'replay-spent-successor': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			const delay = testCase.draw(generators.sampledFrom([0, 35, 300]));
			await replaySpentSuccessor(state, delay);
		},
		'replay-retired-token': async (testCase, state): Promise<void> => {
			testCase.assume(isLive(state) && state.model.retiredTokens.length > 0);
			const retired = testCase.draw(generators.sampledFrom(state.model.retiredTokens));
			await replayRetiredToken(state, retired, drawReplayAttempt(testCase));
		},
		'concurrent-refresh-race': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			await raceRefreshes(state);
		},
		'pre-classification-db-fault': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			await runRefresh(state, activeToken(state), {
				...healthyGrant,
				faultKind: { kind: 'classification' },
			});
		},
		'commit-time-db-fault': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			await runRefresh(state, activeToken(state), {
				...healthyGrant,
				faultKind: { kind: 'commit' },
			});
		},
		'signing-fault': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			await runRefresh(state, activeToken(state), {
				...healthyGrant,
				faultKind: { kind: 'signing' },
			});
		},
		'central-unavailable': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			await runRefresh(state, activeToken(state), {
				...healthyGrant,
				faultKind: { kind: 'unavailable' },
			});
		},
		'central-revocation': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			const active = activeToken(state);
			const replayable = state.model.retiredTokens.filter(
				(retired) => retired.successorToken === active,
			);
			const token = testCase.draw(
				generators.sampledFrom([active, ...replayable.map((retired) => retired.token)]),
			);
			const reason = testCase.draw(generators.sampledFrom(revocationReasons));
			await runRefresh(state, token, revocationAttempt(reason));
		},
		'unknown-token-refusal': async (testCase, state): Promise<void> => {
			await ensureLiveEnrollment(testCase, state);
			await runRefresh(state, unknownToken, healthyGrant);
		},
	},
	invariants: {
		'refresh-family-matches-model': {
			alwaysCheck: true,
			check: async (_testCase, state): Promise<void> => assertStoredFamily(state),
		},
	},
};

/** Names the deterministic witness that failed, since its loop line alone does not say which. */
async function witness(label: string, exercise: () => Promise<void>): Promise<void> {
	try {
		await exercise();
	} catch (error) {
		if (error instanceof Error) error.message = `${label}: ${error.message}`;
		throw error;
	}
}

async function exerciseRequiredCoverage(coverage: SequenceCoverage): Promise<void> {
	const active = await initializeSequence(coverage);
	for (const kind of ['classification', 'commit', 'signing', 'unavailable'] as const) {
		await witness(`active refresh with ${kind} fault`, async (): Promise<void> => {
			await runRefresh(active, activeToken(active), { ...healthyGrant, faultKind: { kind } });
			await assertStoredFamily(active);
		});
	}
	for (const { skewSec } of activeSkewBoundaries) {
		await witness(`active refresh with Central skew ${skewSec}s`, async (): Promise<void> => {
			await runRefresh(active, activeToken(active), { ...healthyGrant, skewSec });
			await assertStoredFamily(active);
		});
	}
	await witness('concurrent refresh race', async (): Promise<void> => {
		await raceRefreshes(active);
		await assertStoredFamily(active);
	});
	await witness('active credential revocation', async (): Promise<void> => {
		await runRefresh(active, activeToken(active), revocationAttempt('enrollmentNotActive'));
	});

	const dropped = await initializeSequence(coverage);
	for (const delay of [35, 43_200, machineRefreshLifetimeSec]) {
		await witness(
			`dropped-response replay after ${delay}s with an active successor`,
			async (): Promise<void> => {
				await replayDroppedResponse(dropped, delay, healthyGrant);
				await assertStoredFamily(dropped);
			},
		);
	}
	await witness('replay while it cannot be stored or signed', async (): Promise<void> => {
		const faulted = await initializeSequence(coverage);
		const retired = await rotateForReplay(faulted);
		await advanceClock(faulted, 3600);
		for (const kind of ['commit', 'signing'] as const) {
			await replayRetiredToken(faulted, retired, { ...healthyGrant, faultKind: { kind } });
			await assertStoredFamily(faulted);
		}
		await replayRetiredToken(faulted, retired, healthyGrant);
		await assertStoredFamily(faulted);
	});
	await witness('replay past the predecessor expiry', async (): Promise<void> => {
		const asleep = await initializeSequence(coverage);
		await replayPastPredecessorExpiry(asleep);
		await assertStoredFamily(asleep);
	});
	await witness('spent-successor replay at 300s', async (): Promise<void> => {
		await replaySpentSuccessor(await initializeSequence(coverage), 300);
	});
	await witness(
		'retired credential revocation while its successor is unused',
		async (): Promise<void> => {
			await replayDroppedResponse(
				await initializeSequence(coverage),
				35,
				revocationAttempt('superseded'),
			);
		},
	);
}

// Deterministic pins run outside any Hegel loop and keep their own census: they document each
// boundary, but they never count toward the generated campaign's reach.
it('exercises all 18 deterministic machine-refresh boundary witnesses', async (): Promise<void> => {
	const pinnedCoverage = createReachTracker(requiredOutcomes);
	await exerciseRequiredCoverage(pinnedCoverage);
	process.stdout.write(
		`Pinned machine-refresh reach: ${JSON.stringify(Object.fromEntries(pinnedCoverage.counts()))}\n`,
	);
	pinnedCoverage.assertAllReached('Pinned machine-refresh witnesses');
});

it('preserves machine refresh resilience across generated lifecycles', async (): Promise<void> => {
	// Swarm testing enables a random subset of the sixteen rules per case, so the budget is sized
	// for every required outcome to be generated on any seed, not just on average.
	const defaultCases = 40;
	const stepCount = 15;
	const generatedCases = fuzzCasesOverride ?? defaultCases;
	const generatedCoverage = createReachTracker(requiredOutcomes);
	await hegel.testAsync(
		boundShrinking(async (testCase): Promise<void> => {
			const state = await initializeSequence(generatedCoverage);
			await hegel.stateful.runAsync(testCase, machine, state, { stepCount });
		}),
		fuzzSettings(defaultCases),
	);
	const reach = JSON.stringify({
		seed: fuzzSeed,
		generatedCases,
		defaultCases,
		stepCount,
		generated: Object.fromEntries(generatedCoverage.counts()),
	});
	process.stdout.write(`Machine-refresh reach: ${reach}\n`);
	if (generatedCases < defaultCases) {
		// A reduced diagnostic run cannot stand in for the campaign, so it records that it did not.
		process.stdout.write(
			JSON.stringify({
				event: 'F1-reduced-run',
				suite: 'machine-refresh-resilience',
				budget: generatedCases,
				defaultCases,
			}) + '\n',
		);
		return;
	}
	generatedCoverage.assertAllReached('Generated machine-refresh reach');
});
