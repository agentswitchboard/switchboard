import { runAuthorizationRevisionDrain } from '@agent-collaboration/sign-in-core';
import {
	createOrganizationFleetCallGuard,
	createOrganizationRevisionDrainTarget,
	type SignInHttpConfiguration,
} from '@agent-collaboration/sign-in-core/better-auth';
import { z } from 'zod';

import { createManualDeadlines } from '#sign-in-test-support/test-fixtures/manual-deadlines';

const synchronizationScopeSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('personInOrganization'),
		organizationId: z.uuidv7(),
		personId: z.uuidv7(),
	}),
	z.strictObject({ kind: z.literal('personEverywhere'), personId: z.uuidv7() }),
	z.strictObject({ kind: z.literal('organization'), organizationId: z.uuidv7() }),
]);

/**
 * D7 proof mode. With a barrier prefix set, each proof drain's renewal send goes out over the
 * real link, then waits at the `hold` barrier `<prefix>:<organizationId>` until the test, having
 * seen central hold that send, releases it; only then does that request's own deadline fire
 * (workerd forbids aborting another request's signal). Central never answers, so only the
 * guard's deadline race can end the wait. Plain data, so it may cross requests.
 */
let renewalDeadlineBarrier: string | null = null;

/**
 * Whether a person-link mint must run under the proof's own deadline source now. A mint's guard
 * run (its renewal, or after an unopened link the recovery's fresh setup) then waits at the
 * barrier, so the run's D7 deadline ends it (R-retrysignal on the mint).
 */
export function proofPersonLinkMintDeadlinesActive(): boolean {
	return renewalDeadlineBarrier !== null;
}

/**
 * The production configuration with a request-local deadline source and, while a barrier prefix
 * is set, a provisioning client that sends through production, waits at the barrier, then fires
 * that request's deadline. Without a prefix the configuration is returned unchanged.
 */
export function withProofRenewalDeadline(
	production: SignInHttpConfiguration,
	arriveAtBarrier: (key: string, event: unknown) => Promise<void>,
): SignInHttpConfiguration {
	if (renewalDeadlineBarrier === null) return production;
	return withProofDeadlines(production, arriveAtBarrier, createManualDeadlines());
}

function withProofDeadlines(
	production: SignInHttpConfiguration,
	arriveAtBarrier: (key: string, event: unknown) => Promise<void>,
	deadlines: ReturnType<typeof createManualDeadlines>,
): SignInHttpConfiguration {
	const barrierPrefix = renewalDeadlineBarrier;
	const centralClient = production.platform.centralClient;
	if (barrierPrefix === null)
		return { ...production, platform: { ...production.platform, deadlines: deadlines.deadlines } };
	return {
		...production,
		platform: {
			...production.platform,
			deadlines: deadlines.deadlines,
			centralClient: {
				...centralClient,
				// The production client sends; the deadline fires once the test releases the barrier.
				provisionOrganization: async (input) => {
					const answer = centralClient.provisionOrganization(input);
					await arriveAtBarrier(`${barrierPrefix}:${input.organizationId}`, {
						point: 'renewal-in-flight',
					});
					deadlines.fire();
					return answer;
				},
			},
		},
	};
}

/**
 * Proof-only controls over production code: run one drain pass (what Node's timer runs), fire
 * its pending renewal deadlines, and read the synchronization status (core read only; the
 * product route waits for the people page).
 */
export async function handleAuthorizationDrainProof(
	request: Request,
	readConfiguration: () => SignInHttpConfiguration,
	arriveAtBarrier: (key: string, event: unknown) => Promise<void>,
): Promise<Response | null> {
	const pathname = new URL(request.url).pathname;
	if (pathname === '/__auth-proof/renewal-deadline' && request.method === 'POST') {
		renewalDeadlineBarrier = z
			.strictObject({ barrierPrefix: z.string().min(1).nullable() })
			.parse(await request.json()).barrierPrefix;
		return Response.json({ barrierPrefix: renewalDeadlineBarrier });
	}
	if (pathname === '/__auth-proof/organization-fleet-call' && request.method === 'POST') {
		// Exactly the guard run each sign-in to Fleet call makes first (WS3 drain on use).
		const { organizationId } = z
			.strictObject({ organizationId: z.uuidv7() })
			.parse(await request.json());
		const configuration = withProofRenewalDeadline(readConfiguration(), arriveAtBarrier);
		return Response.json(await createOrganizationFleetCallGuard(configuration)(organizationId));
	}
	if (pathname === '/__auth-proof/authorization-drain' && request.method === 'POST') {
		const configuration = withProofRenewalDeadline(readConfiguration(), arriveAtBarrier);
		return Response.json(
			await runAuthorizationRevisionDrain({
				...configuration,
				drainOrganization: createOrganizationRevisionDrainTarget(configuration),
			}),
		);
	}
	if (pathname === '/__auth-proof/authorization-sync' && request.method === 'POST') {
		const scope = synchronizationScopeSchema.parse(await request.json());
		return Response.json(
			await readConfiguration().store.revisionDelivery.readSynchronization(scope),
		);
	}
	return null;
}

/** Owns after-response work so a proof can wait for it on an event, never on time. */
export function createDeferredWorkTracker(): {
	readonly track: (work: Promise<unknown>) => Promise<unknown>;
	readonly settled: () => Promise<void>;
	readonly rejectedCount: () => number;
} {
	const pending = new Set<Promise<unknown>>();
	let rejected = 0;
	return {
		track(work: Promise<unknown>): Promise<unknown> {
			const owned = work
				.catch((): void => {
					rejected += 1;
				})
				.finally((): void => {
					pending.delete(owned);
				});
			pending.add(owned);
			return owned;
		},
		async settled(): Promise<void> {
			while (pending.size > 0) await Promise.all(pending);
		},
		rejectedCount: (): number => rejected,
	};
}
