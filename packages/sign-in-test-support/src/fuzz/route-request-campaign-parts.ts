import { afterAll, it } from 'vitest';

import {
	failureReplayFromEnvironment,
	type FailureReplay,
} from '#sign-in-test-support/fuzz/fuzz-settings';
import {
	assertReplayExecutedExactlyOnce,
	assertReplayIsRegistered,
	runCampaignGroup,
	type ReplayReceipt,
} from '#sign-in-test-support/fuzz/request-campaign';
import type { RequestCaller } from '#sign-in-test-support/fuzz/request-case-fixture';
import {
	requestFamilies,
	type RequestFamily,
} from '#sign-in-test-support/fuzz/request-families/index';
import { createCallerHarnessLanes } from '#sign-in-test-support/fuzz/request-shared-harness';
import { routeKey } from '#sign-in-test-support/fuzz/route-classification';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';

export const routeRequestCampaignPartCount = 5;

export interface RouteRequestCampaignGroup {
	readonly family: RequestFamily;
	readonly caller: RequestCaller;
}

export function routeRequestCampaignGroups(): readonly RouteRequestCampaignGroup[] {
	const groups: RouteRequestCampaignGroup[] = [];
	for (const family of requestFamilies) {
		for (const caller of family.callers) {
			groups.push({ family, caller });
		}
	}
	return groups;
}

export function routeRequestGroupsForPart(
	part: number,
	partCount: number = routeRequestCampaignPartCount,
): readonly RouteRequestCampaignGroup[] {
	if (!Number.isInteger(partCount) || partCount < 1) {
		throw new RangeError(`partCount must be a positive integer, received ${String(partCount)}`);
	}
	if (!Number.isInteger(part) || part < 1 || part > partCount) {
		throw new RangeError(
			`part must be an integer between 1 and ${String(partCount)}, received ${String(part)}`,
		);
	}
	return routeRequestCampaignGroups().filter((_, index) => index % partCount === part - 1);
}

export function routeRequestPartForGroup(
	route: string,
	caller: string,
	partCount: number = routeRequestCampaignPartCount,
): number | undefined {
	if (!Number.isInteger(partCount) || partCount < 1) {
		throw new RangeError(`partCount must be a positive integer, received ${String(partCount)}`);
	}
	const groupIndex = routeRequestCampaignGroups().findIndex(
		(group) => routeKey(group.family.route) === route && group.caller === caller,
	);
	if (groupIndex < 0) {
		return undefined;
	}
	return (groupIndex % partCount) + 1;
}

export function registerRouteRequestCampaignPart(
	part: number,
	replay: FailureReplay | undefined = failureReplayFromEnvironment,
): void {
	const groups = routeRequestGroupsForPart(part);

	// A printed case the inventory does not run, or that belongs to another part file, fails loudly
	// before any hooks or groups register so wrong-part CLI targeting can never silently pass.
	if (replay !== undefined) {
		assertReplayIsRegistered(replay, requestFamilies);
		const ownerPart = routeRequestPartForGroup(replay.route, replay.caller);
		if (ownerPart !== part) {
			throw new Error(
				`SIGN_IN_FUZZ_REPLAY names ${replay.route} as ${replay.caller}, which belongs to route-requests-part-${String(ownerPart)}.host.e2e.test.ts (not part ${String(part)}); target that file to replay it.`,
			);
		}
	}

	useControlledSignInClock();

	// Design B on the Node host: one host per caller, the callers running at the same time. On the
	// workerd host the three runtimes plus the sequence file oversubscribe the CPU (measured: slower
	// than one host, and two extra unreproducible failures), so every caller shares one host there.
	// Every case still resets storage and uses a fresh browser address on its host.
	const lanes = createCallerHarnessLanes(['signed-out', 'member', 'owner'] as const, {
		concurrent: process.env.SIGN_IN_TEST_HOST === 'node',
	});
	afterAll(async () => lanes.close());

	/**
	 * One group (a route as a caller): the coverage pass visits every variant family of the route once,
	 * each as its own Hegel run whose variant is fixed by the step it is closed over (so a replay or a
	 * shrink candidate is always the same variant family, a function of the draw alone), then any extra
	 * cases (a deep `SIGN_IN_FUZZ_CASES`) draw their variant family from the same list. The plan comes
	 * from the real fixture context of the group's first case, and every later case must see the same
	 * field inventory.
	 */
	const receipt: ReplayReceipt = { executedCases: 0 };
	afterAll(() => {
		assertReplayExecutedExactlyOnce(replay, receipt);
	});

	for (const { family, caller } of groups) {
		it.concurrent(`S2 ${routeKey(family.route)} as ${caller}: documented-answer, credential-disclosure, identity-disclosure, refusal-effects`, async () => {
			await runCampaignGroup({
				lanes,
				family,
				caller,
				replay,
				receipt,
			});
		});
	}
}
