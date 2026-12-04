import { afterAll, expect, it } from 'vitest';

import { parseFailureReplay } from '#sign-in-test-support/fuzz/fuzz-settings';
import {
	assertReplayExecutedExactlyOnce,
	runCampaignGroup,
	runRequestGroup,
	type ReplayReceipt,
} from '#sign-in-test-support/fuzz/request-campaign';
import type { ObservedRequestAnswer } from '#sign-in-test-support/fuzz/request-disclosure';
import {
	requestFamilies,
	type GeneratedRequest,
} from '#sign-in-test-support/fuzz/request-families/index';
import { variantKey } from '#sign-in-test-support/fuzz/request-families/request-family';
import { syntheticRequestFamilyContext } from '#sign-in-test-support/fuzz/request-families/synthetic-context';
import { createCallerHarnessLanes } from '#sign-in-test-support/fuzz/request-shared-harness';
import { routeClassification, routeKey } from '#sign-in-test-support/fuzz/route-classification';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';

useControlledSignInClock();

const lanes = createCallerHarnessLanes(['signed-out', 'member', 'owner'] as const, {
	concurrent: false,
});
afterAll(async () => lanes.close());

const namedProperty = 'S2 no-server-error: generated input without injected storage faults';

/**
 * A planted failure, in this test-support stub and not in product code: the host answers every
 * request, and for the callback URL boundary request (whose length the generator draws, so the print carries
 * draws and the request depends on them) the stub reports a server error, which the campaign's no-server-error property
 * refuses. Deterministic, so the printed evidence of the failed run must fail the same way.
 */
const plantedMinimumLength = 5;

function plantServerError(bodies: string[], onlyField?: string) {
	return (answer: ObservedRequestAnswer, request: GeneratedRequest): ObservedRequestAnswer => {
		if (
			request.variant.mutation !== 'boundary' ||
			(onlyField !== undefined && request.variant.field !== onlyField)
		)
			return answer;
		// The issuer port differs between hosts; the drawn content is what a replay must reproduce.
		const body = (typeof request.init.body === 'string' ? request.init.body : '').replaceAll(
			/127\.0\.0\.1:\d+/gu,
			'host',
		);
		// Fails only for a long enough value: only a replay of the printed draw sends that many characters.
		if ((/x+/u.exec(body)?.[0].length ?? 0) <= plantedMinimumLength) return answer;
		bodies.push(body);
		return { ...answer, status: 500 };
	};
}

const family = requestFamilies.find(
	(candidate) =>
		candidate.route.path === '/api/auth/sign-in/social' && candidate.callers.includes('signed-out'),
);
const classification = routeClassification.find(
	(row) => family !== undefined && routeKey(row) === routeKey(family.route),
);

const callbackBoundaryVariant = 'json|callbackURL|boundary';
const malformedVariant = 'malformed|-|valid';

function throwUndefinedReason(): never {
	const reason: unknown = undefined;
	throw reason;
}

it('replays a failed scheduled host case, counts reproduced and undefined failures, and regains a healthy lane', async () => {
	if (family === undefined || classification === undefined)
		throw new Error('the social sign-in family is missing');
	const expectedCallbackBoundaryOffset = family
		.variantSteps(syntheticRequestFamilyContext)
		.map(variantKey)
		.indexOf(callbackBoundaryVariant);
	expect(expectedCallbackBoundaryOffset).toBeGreaterThan(0);
	const group = {
		family,
		caller: 'signed-out',
		classification,
	} as const;
	const failedBodies: string[] = [];
	const replayedBodies: string[] = [];
	let failedHarness: unknown;
	// 1. The failing run: target the failing scheduled variant directly at its original plan offset
	//    with bounded driver shrinking so its error message carries the full scheduled print.
	const printed = await lanes
		.run('signed-out', async (harness) => {
			failedHarness = harness;
			return runRequestGroup({
				...group,
				harness,
				observeAnswer: plantServerError(failedBodies, 'callbackURL'),
				scheduledVariant: callbackBoundaryVariant,
				maximumShrinkReplays: 1,
			});
		})
		.then(
			() => {
				throw new Error('the planted failure did not fail the campaign group');
			},
			(error: unknown) => (error instanceof Error ? error.message : String(error)),
		);
	expect(printed).toContain(namedProperty);
	// The print carries the whole identity: seed, offset, route, caller, variant and the draws.
	const replay = parseFailureReplay(printed);
	expect(replay.seed).toBeTypeOf('number');
	// The coverage pass runs variant family n at seed offset n: targeting a variant keeps its exact plan offset.
	expect(replay.offset).toBe(expectedCallbackBoundaryOffset);
	expect(replay.route).toBe(routeKey(family.route));
	expect(replay.caller).toBe('signed-out');
	expect(replay.variant).toBe(callbackBoundaryVariant);
	expect(replay.mode).toBe('scheduled');
	expect(replay.evidence.complete).toBe(true);
	// One draw, the drawn length: the latest executed failure (the shrink is bounded, so not the minimum).
	expect(replay.evidence.draws).toHaveLength(1);
	expect(replay.evidence.draws[0]).toBeGreaterThan(plantedMinimumLength);
	// 2. The red replay, from that print alone through the group entry: the same named property fails
	//    with exact body reconstruction, counted as executed once and without a zero-case error.
	const receipt: ReplayReceipt = { executedCases: 0 };
	const replayed = await runCampaignGroup({
		lanes,
		family,
		caller: 'signed-out',
		replay,
		receipt,
		observeAnswer: plantServerError(replayedBodies, 'callbackURL'),
	}).then(
		() => {
			throw new Error('the replay of the printed failure did not fail');
		},
		(error: unknown) => (error instanceof Error ? error.message : String(error)),
	);
	expect(replayed).toContain(namedProperty);
	expect(replayed).not.toMatch(/executed \d+ cases/u);
	expect(receipt.executedCases).toBe(1);
	expect(() => {
		assertReplayExecutedExactlyOnce(replay, receipt);
	}).not.toThrow();
	// The replay sent exactly the request of the latest executed failure: the printed draws, not new ones.
	expect(replayedBodies).toEqual([failedBodies.at(-1)]);
	expect(failedBodies.at(-1)).toBeDefined();
	// 3. A rejection that carries undefined is a failure of the case, not a passed replay.
	const undefinedReceipt: ReplayReceipt = { executedCases: 0 };
	const outcome = await runCampaignGroup({
		lanes,
		family,
		caller: 'signed-out',
		replay,
		receipt: undefinedReceipt,
		observeAnswer: (): ObservedRequestAnswer => throwUndefinedReason(),
	}).then(
		() => 'resolved',
		(error: unknown) =>
			error === undefined ? 'rejected with undefined' : 'rejected with an error',
	);
	expect(outcome).toBe('rejected with undefined');
	expect(undefinedReceipt.executedCases).toBe(1);
	// 4. Without the planted failure the same printed case passes on a fresh healthy lane: failed
	//    runs discarded their host, the failure was the plant's, and replay really hit the host.
	let greenHarness: unknown;
	await expect(
		lanes.run('signed-out', async (harness) => {
			greenHarness = harness;
			return runRequestGroup({ ...group, harness, replay });
		}),
	).resolves.toEqual({ executedCases: 1 });
	expect(greenHarness).toBeDefined();
	expect(greenHarness).not.toBe(failedHarness);
	// 5. A replay whose group does not run executes nothing, and the count says so.
	const idleReceipt: ReplayReceipt = { executedCases: 0 };
	await runCampaignGroup({
		lanes,
		family,
		caller: 'member',
		replay,
		receipt: idleReceipt,
	});
	expect(idleReceipt.executedCases).toBe(0);
	expect(() => {
		assertReplayExecutedExactlyOnce(replay, idleReceipt);
	}).toThrow(/executed 0 cases, not exactly one/u);
}, 600_000);

/**
 * S2 on the host: a wrong build (a test-support stub, not product code) that gives a permitted caller
 * a credential-free 200 `{}` for a malformed generated body. The campaign's own documented-answer
 * check, given the generated request, must fail the group with its named property.
 */
it('the host campaign fails a permitted caller that got a credential-free 200 for a malformed body', async () => {
	if (family === undefined || classification === undefined)
		throw new Error('the social sign-in family is missing');
	const seen: string[] = [];
	const message = await lanes
		.run('signed-out', async (harness) =>
			runRequestGroup({
				family,
				caller: 'signed-out',
				classification,
				harness,
				scheduledVariant: malformedVariant,
				maximumShrinkReplays: 1,
				observeAnswer: (answer, request) => {
					if (request.variant.encoding !== 'malformed') return answer;
					seen.push(request.label);
					return {
						...answer,
						status: 200,
						headers: new Headers({ 'content-type': 'application/json' }),
						text: '{}',
						body: {},
						bodyKind: 'json',
					};
				},
			}),
		)
		.then(
			() => {
				throw new Error('a 200 for a malformed body passed the campaign');
			},
			(error: unknown) => (error instanceof Error ? error.message : String(error)),
		);
	expect(seen.length).toBeGreaterThan(0);
	expect(message).toContain('S2 documented-answer');
}, 600_000);

/**
 * The optional random tail draws its variant before its fields. A randomly selected string-boundary
 * variant fails (a stub again), prints its mode and both draws, replays to the same request body and
 * the same named property, and passes without the plant. A print whose variant draw does not match
 * the printed variant is refused instead of misaligning the field draws.
 */
it('replays a randomly selected string-boundary variant from its printed variant draw and field draw', async () => {
	if (family === undefined || classification === undefined)
		throw new Error('the social sign-in family is missing');
	const group = { family, caller: 'signed-out', classification } as const;
	const failedBodies: string[] = [];
	const replayedBodies: string[] = [];
	const printed = await lanes
		.run('signed-out', async (harness) =>
			runRequestGroup({
				...group,
				harness,
				observeAnswer: plantServerError(failedBodies),
				randomCasesOnly: 60,
				maximumShrinkReplays: 1,
			}),
		)
		.then(
			() => {
				throw new Error('the planted failure did not fail the random tail');
			},
			(error: unknown) => (error instanceof Error ? error.message : String(error)),
		);
	expect(printed).toContain(namedProperty);
	const replay = parseFailureReplay(printed);
	expect(replay.mode).toBe('random');
	expect(replay.variant.endsWith('|boundary')).toBe(true);
	expect(replay.evidence.complete).toBe(true);
	// Two draws: the variant itself, then the drawn length.
	expect(replay.evidence.draws).toHaveLength(2);
	expect(replay.evidence.draws[0]).toMatchObject({ mutation: 'boundary' });
	expect(replay.evidence.draws[1]).toBeGreaterThan(plantedMinimumLength);
	const replayed = await lanes
		.run('signed-out', async (harness) =>
			runRequestGroup({
				...group,
				harness,
				observeAnswer: plantServerError(replayedBodies),
				replay,
			}),
		)
		.then(
			() => {
				throw new Error('the replay of the printed random case did not fail');
			},
			(error: unknown) => (error instanceof Error ? error.message : String(error)),
		);
	expect(replayed).toContain(namedProperty);
	expect(replayedBodies).toEqual([failedBodies.at(-1)]);
	// Without the plant the printed case passes, and it executes exactly one case.
	await expect(
		lanes.run('signed-out', async (harness) => runRequestGroup({ ...group, harness, replay })),
	).resolves.toEqual({ executedCases: 1 });
	// A print whose variant draw is not the printed variant is refused (the field draws would be misaligned).
	const otherVariant = family
		.variantSteps(syntheticRequestFamilyContext)
		.map(variantKey)
		.find((key) => key !== replay.variant);
	if (otherVariant === undefined) throw new Error('the family plans a single variant');
	await expect(
		lanes.run('signed-out', async (harness) =>
			runRequestGroup({ ...group, harness, replay: { ...replay, variant: otherVariant } }),
		),
	).rejects.toThrow(/misaligned/u);
}, 900_000);
