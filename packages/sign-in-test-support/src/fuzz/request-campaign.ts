import { machineTokenResponseSchema } from '@agent-collaboration/sign-in-core/better-auth';
import * as hegel from '@hegeldev/hegel';
import { expect } from 'vitest';

import { readCentralAcknowledgements } from '#sign-in-test-support/fuzz/central-acknowledgements';
import { assertDocumentedAnswer } from '#sign-in-test-support/fuzz/documented-answer';
import {
	boundShrinking,
	caseIdentityNote,
	fuzzCasesOverride,
	fuzzSeed,
	fuzzSettingsExact,
	scriptedTestCase,
	type FailureReplay,
} from '#sign-in-test-support/fuzz/fuzz-settings';
import { defaultRequestWitnessIndexes } from '#sign-in-test-support/fuzz/request-campaign-witnesses';
import {
	createRequestCaseFixture,
	type RequestCaller,
	type RequestHarness,
} from '#sign-in-test-support/fuzz/request-case-fixture';
import {
	assertDocumentedErrorBody,
	assertGenericRefusalBody,
	assertRequestDisclosure,
	isBoundMachineRefresh,
	observeRequestAnswer,
	type ObservedRequestAnswer,
} from '#sign-in-test-support/fuzz/request-disclosure';
import type {
	GeneratedRequest,
	RequestFamily,
} from '#sign-in-test-support/fuzz/request-families/index';
import {
	variantKey,
	type VariantStep,
} from '#sign-in-test-support/fuzz/request-families/request-family';
import { syntheticRequestFamilyContext } from '#sign-in-test-support/fuzz/request-families/synthetic-context';
import { assertRequestRefusalEffects } from '#sign-in-test-support/fuzz/request-refusal-effects';
import type { CallerHarnessLanes } from '#sign-in-test-support/fuzz/request-shared-harness';
import { readRequestStorageSnapshot } from '#sign-in-test-support/fuzz/request-storage-snapshot';
import {
	routeClassification,
	routeKey,
	type RouteClassification,
} from '#sign-in-test-support/fuzz/route-classification';

/**
 * One group (a route as a caller). The default host pass sends the wire witnesses at their full
 * inventory indexes. An explicit `SIGN_IN_FUZZ_CASES` uses the full schedule and any extra random
 * draws. Every live case checks the full field inventory against the unit-proven inventory.
 *
 * With `replay` (printed evidence of one failed case), the group runs only that case, answering its
 * draws from the print, against the same property.
 */
export async function runRequestGroup(props: {
	readonly harness: RequestHarness;
	readonly family: RequestFamily;
	readonly caller: RequestCaller;
	readonly classification: RouteClassification;
	readonly replay?: FailureReplay | undefined;
	/**
	 * A test-support stub between the host's answer and the oracles: a test plants a deterministic
	 * failure here (never in product code) to prove a printed failure replays.
	 */
	readonly observeAnswer?:
		| ((answer: ObservedRequestAnswer, request: GeneratedRequest) => ObservedRequestAnswer)
		| undefined;
	/**
	 * Run only the random tail, this many cases (the coverage pass is skipped), so a test can reach
	 * a randomly selected variant without a deep run.
	 */
	readonly randomCasesOnly?: number | undefined;
	/**
	 * Run only one named scheduled variant at its original plan index and seed offset, so a driver
	 * test can reach a planted failure without walking earlier variants.
	 */
	readonly scheduledVariant?: string | undefined;
	/** Override the shrink-replay cap for a driver proof; omitted, the campaign uses `maximumShrinkReplays`. */
	readonly maximumShrinkReplays?: number | undefined;
	/** Called when a case starts executing, whatever its result: the replay count is not the result's. */
	readonly onCaseExecuted?: (() => void) | undefined;
}): Promise<{ readonly executedCases: number }> {
	const { harness, family, caller, classification } = props;
	let caseNumber = 0;
	let planKeys: readonly string[] | undefined;
	const expectedPlanKeys = planKeysOf(family);
	const runCase = async (
		testCase: Pick<hegel.TestCase, 'draw'>,
		note: (text: string) => void,
		identity: { readonly stepIndex: number | undefined; readonly offset: number },
	): Promise<void> => {
		caseNumber += 1;
		props.onCaseExecuted?.();
		process.stdout.write(
			JSON.stringify({
				event: 'F1-case-start',
				route: routeKey(family.route),
				caller,
				caseNumber,
				seed: fuzzSeed,
				offset: identity.offset,
				mode: identity.stepIndex === undefined ? 'random' : 'scheduled',
				variant:
					identity.stepIndex === undefined ? null : (expectedPlanKeys[identity.stepIndex] ?? null),
			}) + '\n',
		);
		const fixture = await createRequestCaseFixture({
			caller,
			path: family.route.path,
			existingHarness: harness,
			machineRefreshVariant:
				family.route.path === '/api/auth/oauth2/token' &&
				(identity.stepIndex === undefined ||
					expectedPlanKeys[identity.stepIndex]?.endsWith('|machine-refresh') === true),
		});
		const steps = family.variantSteps(fixture.context);
		const keys = steps.map(variantKey);
		planKeys ??= keys;
		expect(keys, 'S2 live field inventory changed between cases').toEqual(planKeys);
		// The unit proofs (request-budget.unit.test.ts) use the synthetic context: it must carry the live field inventory.
		expect(keys, 'S2 live field inventory differs from the proved one').toEqual(expectedPlanKeys);
		const generated = family.generate(
			testCase,
			fixture.context,
			identity.stepIndex === undefined ? undefined : steps[identity.stepIndex],
		);
		note(
			caseIdentityNote({
				offset: identity.offset,
				route: routeKey(family.route),
				caller,
				variant: variantKey(generated.variant),
				mode: identity.stepIndex === undefined ? 'random' : 'scheduled',
			}),
		);
		const before = await readRequestStorageSnapshot(fixture.harness.database);
		const exchangesBefore = fixture.harness.centralProvisioning.exchanges.length;
		const response = await fixture.harness.auth(generated.pathname, {
			...generated.init,
			headers: {
				...Object.fromEntries(new Headers(generated.init.headers)),
				cookie: fixture.cookie,
			},
		});
		const observed = await observeRequestAnswer(response);
		const answer = props.observeAnswer?.(observed, generated) ?? observed;
		if (
			generated.variant.encoding === 'form' &&
			generated.variant.mutation === 'valid' &&
			generated.variant.field === null
		) {
			if (generated.variant.flow === 'machine-refresh')
				expect(answer.status, 'S2 registered machine refresh succeeds').toBe(200);
			if (family.route.path === '/api/auth/oauth2/revoke')
				expect(
					[answer.status, answer.body],
					'S2 registered machine refresh credential cannot be revoked here',
				).toEqual([403, { error: 'machine_revocation_forbidden' }]);
		}
		await fixture.harness.settleDeferredWork();
		const after = await readRequestStorageSnapshot(fixture.harness.database);
		expect(
			answer.status,
			'S2 no-server-error: generated input without injected storage faults',
		).toBeLessThan(500);
		assertDocumentedAnswer({
			classification,
			caller,
			request: generated,
			status: answer.status,
			boundMachineRefresh: isBoundMachineRefresh(fixture.context, generated),
		});
		assertDocumentedErrorBody({
			documentedErrorBodies: classification.documentedErrorBodies,
			answer,
			caller,
			request: generated,
		});
		// The campaign uses an unissued code. Only the typed expiry refusal may
		// carry a nested reason, and only for a signed-in caller on these three routes.
		const cliDeviceRequest = [
			'/api/auth/cli-device/lookup',
			'/api/auth/cli-device/approve',
			'/api/auth/cli-device/deny',
		].includes(family.route.path);
		const expectedExpiry =
			cliDeviceRequest &&
			caller !== 'signed-out' &&
			generated.variant.encoding === 'json' &&
			generated.variant.mutation === 'valid';
		if (
			expectedExpiry ||
			(cliDeviceRequest &&
				caller !== 'signed-out' &&
				answer.status === 400 &&
				typeof answer.body === 'object' &&
				answer.body !== null &&
				'reason' in answer.body)
		) {
			expect(answer.status).toBe(400);
			expect(answer.bodyKind).toBe('json');
			expect(answer.body).toStrictEqual({ error: 'expired_token', reason: { kind: 'expired' } });
		} else
			assertGenericRefusalBody(answer, {
				htmlRefusalDocumented: classification.htmlRefusals?.includes(answer.status) === true,
				...(classification.signedInRouteContextRefusal === undefined
					? {}
					: { signedInRouteContextRefusal: classification.signedInRouteContextRefusal }),
				...(classification.deviceDecisionRefusal === undefined
					? {}
					: { deviceDecisionRefusal: classification.deviceDecisionRefusal }),
			});
		assertRequestDisclosure({
			fixture,
			path: family.route.path,
			request: generated,
			answer,
			before,
			after,
		});
		if (answer.status === 200 && generated.variant.flow === 'machine-refresh') {
			// Probe the returned credential after the first rotation's storage assertions.
			const { machine_client_id, refresh_token } = machineTokenResponseSchema.parse(answer.body);
			const followUp = await fixture.harness.auth(family.route.path, {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({
					grant_type: 'refresh_token',
					client_id: machine_client_id,
					refresh_token,
				}),
			});
			await followUp.body?.cancel();
			expect(followUp.status, 'S2 returned machine refresh credential is accepted').toBe(200);
		}
		if (answer.status >= 400 || answer.headers.get('location')?.includes('error='))
			assertRequestRefusalEffects({
				classification,
				fixture,
				before,
				after,
				request: generated,
				answer,
				// Central's actual replies during this request: the only acknowledgement evidence.
				central: {
					acknowledgements: readCentralAcknowledgements(
						fixture.harness.centralProvisioning.exchanges.slice(exchangesBefore),
					),
				},
			});
		process.stdout.write(
			JSON.stringify({
				event: 'F1-case-end',
				route: routeKey(family.route),
				caller,
				caseNumber,
			}) + '\n',
		);
	};
	const runCases = async (cases: {
		readonly stepIndex: number | undefined;
		readonly cases: number;
		readonly seedOffset: number;
	}): Promise<void> => {
		await hegel.testAsync(
			boundShrinking(
				async (testCase, note): Promise<void> => {
					await runCase(testCase, note, { stepIndex: cases.stepIndex, offset: cases.seedOffset });
				},
				props.maximumShrinkReplays === undefined
					? {}
					: { maximumReplays: props.maximumShrinkReplays },
			),
			fuzzSettingsExact(cases.cases, cases.seedOffset),
		);
	};
	if (props.replay !== undefined) {
		const replay = props.replay;
		if (replay.route !== routeKey(family.route) || replay.caller !== caller)
			throw new Error(
				`The printed case is for ${replay.route} as ${replay.caller}, not ${routeKey(family.route)} as ${caller}`,
			);
		const stepIndex = expectedPlanKeys.indexOf(replay.variant);
		if (stepIndex < 0) throw new Error(`The printed variant ${replay.variant} is not planned`);
		const scripted = scriptedTestCase(replay.evidence);
		let variantDraw = replay.mode === 'random';
		// A random case drew its variant before its fields: that draw is replayed as the generator makes
		// it (so the field draws stay aligned) and must be the printed variant.
		const drawer: Pick<hegel.TestCase, 'draw'> = {
			draw: <Value>(generator: Parameters<hegel.TestCase['draw']>[0]): Value => {
				const value = scripted.draw(generator) as Value;
				if (variantDraw) {
					variantDraw = false;
					const drawn = variantKey(value as VariantStep);
					if (drawn !== replay.variant)
						throw new Error(
							`The first recorded draw is variant ${drawn}, not the printed ${replay.variant}: the draws would be misaligned`,
						);
				}
				return value;
			},
		};
		// A tagged result, not undefined, tells a passed case from a failed one: a rejection that carries
		// undefined is still a failure.
		let result: { readonly kind: 'passed' } | { readonly kind: 'failed'; readonly error: unknown } =
			{
				kind: 'passed',
			};
		try {
			await runCase(drawer, () => undefined, {
				stepIndex: replay.mode === 'random' ? undefined : stepIndex,
				offset: replay.offset,
			});
		} catch (error) {
			result = { kind: 'failed', error };
		}
		// A replay that executed nothing, or more than the one printed case, proves nothing.
		if (caseNumber !== 1)
			throw new Error(`The replay executed ${caseNumber} cases, not exactly one`);
		// The printed case's own failure is what the replay reports.
		if (result.kind === 'failed') throw result.error;
		return { executedCases: caseNumber };
	}
	if (props.randomCasesOnly !== undefined) {
		await runCases({
			stepIndex: undefined,
			cases: props.randomCasesOnly,
			seedOffset: expectedPlanKeys.length,
		});
		return { executedCases: caseNumber };
	}
	if (props.scheduledVariant !== undefined) {
		const stepIndex = expectedPlanKeys.indexOf(props.scheduledVariant);
		if (stepIndex < 0)
			throw new Error(`The scheduled variant ${props.scheduledVariant} is not planned`);
		await runCases({ stepIndex, cases: 1, seedOffset: stepIndex });
		return { executedCases: caseNumber };
	}
	if (fuzzCasesOverride === undefined) {
		const witnessIndexes = defaultRequestWitnessIndexes(
			family.variantSteps(syntheticRequestFamilyContext),
		);
		for (const stepIndex of witnessIndexes)
			await runCases({ stepIndex, cases: 1, seedOffset: stepIndex });
		return { executedCases: caseNumber };
	}
	// The first case also reads the plan from the real context; it is the first variant family.
	await runCases({ stepIndex: 0, cases: 1, seedOffset: 0 });
	const planLength = planKeys?.length ?? 1;
	const budget = fuzzCasesOverride;
	if (budget < planLength)
		process.stdout.write(
			JSON.stringify({
				event: 'F1-reduced-run',
				route: routeKey(family.route),
				caller,
				budget,
				variantFamilies: planLength,
			}) + '\n',
		);
	for (let stepIndex = 1; stepIndex < Math.min(budget, planLength); stepIndex += 1)
		await runCases({ stepIndex, cases: 1, seedOffset: stepIndex });
	if (budget > planLength)
		await runCases({ stepIndex: undefined, cases: budget - planLength, seedOffset: planLength });
	return { executedCases: caseNumber };
}

/**
 * A printed case names a route and a caller the campaign must actually run. Checked before any
 * group registers: a print from an older route inventory fails loudly instead of skipping every
 * group and reporting green with nothing replayed.
 */
export function assertReplayIsRegistered(
	replay: Pick<FailureReplay, 'route' | 'caller'>,
	families: readonly RequestFamily[],
): void {
	const registered = families.some(
		(family) =>
			routeKey(family.route) === replay.route &&
			(family.callers as readonly string[]).includes(replay.caller),
	);
	if (!registered)
		throw new Error(
			`SIGN_IN_FUZZ_REPLAY names ${replay.route} as ${replay.caller}, which the campaign inventory does not run: nothing would be replayed`,
		);
}

/** The variant keys the family plans for the synthetic context (the proved inventory every live case must equal). */
function planKeysOf(family: RequestFamily): readonly string[] {
	return family.variantSteps(syntheticRequestFamilyContext).map(variantKey);
}

/** How many cases a replay actually executed: counted when a case starts, independent of its result. */
export interface ReplayReceipt {
	executedCases: number;
}

/**
 * One group of the campaign as the host file runs it: only the group a printed case names runs when
 * a replay is set, and every executed case is counted on the receipt whether it passes or fails.
 */
export async function runCampaignGroup(props: {
	readonly lanes: CallerHarnessLanes<RequestCaller>;
	readonly family: RequestFamily;
	readonly caller: RequestCaller;
	readonly replay: FailureReplay | undefined;
	readonly receipt: ReplayReceipt;
	readonly observeAnswer?: Parameters<typeof runRequestGroup>[0]['observeAnswer'];
}): Promise<void> {
	const { family, caller, replay } = props;
	if (replay !== undefined && (replay.route !== routeKey(family.route) || replay.caller !== caller))
		return;
	const classification = routeClassification.find(
		(row) => routeKey(row) === routeKey(family.route),
	);
	if (classification === undefined) throw new Error('S1 classification missing for request family');
	await props.lanes.run(caller, async (harness) =>
		runRequestGroup({
			harness,
			family,
			caller,
			classification,
			replay,
			observeAnswer: props.observeAnswer,
			onCaseExecuted: (): void => {
				props.receipt.executedCases += 1;
			},
		}),
	);
}

/** A replay that executed nothing, or more than its one printed case, is not a replay. */
export function assertReplayExecutedExactlyOnce(
	replay: FailureReplay | undefined,
	receipt: ReplayReceipt,
): void {
	if (replay !== undefined && receipt.executedCases !== 1)
		throw new Error(`SIGN_IN_FUZZ_REPLAY executed ${receipt.executedCases} cases, not exactly one`);
}
