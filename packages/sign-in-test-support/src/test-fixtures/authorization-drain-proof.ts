import { runAuthorizationRevisionDrain } from '@agent-collaboration/sign-in-core';
import {
	createOrganizationFleetCallGuard,
	type PersonLinkForwarder,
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
 * WS7 R-retrysignal proof mode, on the person link. With this prefix set, a person-link upgrade's
 * forwarder is the host's own over an observing wrapper: the first forward passes through; the
 * second (the guard run's retry after a recovery) goes out to the link, then waits at the `hold`
 * barrier `<prefix>:<organizationId>` and fires the run's deadline once released. Each forward's
 * signal state is kept as plain data, readable across requests.
 */
let retryDeadlineBarrier: string | null = null;
const retryTransportObservations: {
	readonly first: string;
	readonly retry: string;
	readonly samePath: boolean;
}[] = [];

/** Whether a person-link upgrade must run under the proof's own deadline source now. */
export function proofPersonLinkDeadlinesActive(): boolean {
	return renewalDeadlineBarrier !== null || retryDeadlineBarrier !== null;
}

function signalState(signal: AbortSignal): string {
	if (!signal.aborted) return 'not-aborted';
	const reason: unknown = signal.reason;
	return `aborted:${reason instanceof Error ? reason.name : 'unnamed'}`;
}

function linkOrganizationId(upstream: Request): string {
	return /\/v1\/organizations\/([^/]+)\//u.exec(new URL(upstream.url).pathname)?.[1] ?? '';
}

/**
 * One person-link upgrade under the proof's deadline modes: the production configuration with a
 * request-local deadline source (and the D7 renewal barrier, if set), and the host's forwarder
 * (observed, with its retry held at the R-retrysignal barrier, if set). Without either mode both
 * are returned unchanged.
 */
export function withProofPersonLinkDeadlines(props: {
	readonly production: SignInHttpConfiguration;
	readonly arriveAtBarrier: (key: string, event: unknown) => Promise<void>;
	readonly forward: PersonLinkForwarder;
}): { readonly configuration: SignInHttpConfiguration; readonly forward: PersonLinkForwarder } {
	const retryPrefix = retryDeadlineBarrier;
	if (!proofPersonLinkDeadlinesActive())
		return { configuration: props.production, forward: props.forward };
	const deadlines = createManualDeadlines();
	const configuration = withProofDeadlines(props.production, props.arriveAtBarrier, deadlines);
	if (retryPrefix === null) return { configuration, forward: props.forward };
	let first: Request | null = null;
	return {
		configuration,
		async forward(upstream): Promise<Response> {
			if (first === null) {
				first = upstream;
				return props.forward(upstream);
			}
			const firstSent = first;
			const reply = props.forward(upstream);
			// The retry's own outcome is the run's to read; an abort here must not go unhandled.
			reply.catch((): void => undefined);
			await props.arriveAtBarrier(`${retryPrefix}:${linkOrganizationId(upstream)}`, {
				point: 'retry-in-flight',
			});
			deadlines.fire();
			retryTransportObservations.push({
				first: signalState(firstSent.signal),
				retry: signalState(upstream.signal),
				samePath: new URL(firstSent.url).pathname === new URL(upstream.url).pathname,
			});
			return reply;
		},
	};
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
	if (pathname === '/__auth-proof/retry-deadline' && request.method === 'POST') {
		retryDeadlineBarrier = z
			.strictObject({ barrierPrefix: z.string().min(1).nullable() })
			.parse(await request.json()).barrierPrefix;
		retryTransportObservations.length = 0;
		return Response.json({ barrierPrefix: retryDeadlineBarrier });
	}
	if (pathname === '/__auth-proof/retry-signal' && request.method === 'GET')
		return Response.json({ observations: retryTransportObservations });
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
				prepareFleetCall: createOrganizationFleetCallGuard(configuration),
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
} {
	const pending = new Set<Promise<unknown>>();
	return {
		track(work: Promise<unknown>): Promise<unknown> {
			const owned = work
				.catch((): void => undefined)
				.finally((): void => {
					pending.delete(owned);
				});
			pending.add(owned);
			return owned;
		},
		async settled(): Promise<void> {
			while (pending.size > 0) await Promise.all(pending);
		},
	};
}
