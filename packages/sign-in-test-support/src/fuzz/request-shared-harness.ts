import { createFuzzMachineOptions } from '#sign-in-test-support/fuzz/machine-login-fixture';
import {
	resetRequestHarness,
	type RequestHarness,
} from '#sign-in-test-support/fuzz/request-case-fixture';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';

/**
 * One host serves every route/caller group of a file, so the per-group host start (about 3.4 s
 * on both hosts) is paid once. Isolation stays per case: the first case on a harness runs native
 * setup and captures a harness-bound baseline snapshot; later cases restore SQLite and Central
 * peer state atomically, verify row counts and an empty cookie jar, hydrate a cloned TOTP
 * authenticator, and run live `set-active`, `get-session`, per-route ceremonies and a fresh
 * browser address (`createRequestCaseFixture`).
 *
 * Isolation boundary (what the shared host carries over, and how each item is isolated):
 * - storage: atomically wiped in reverse FK order and restored from that harness's natively-created
 *   baseline SQL (or wiped empty on `resetRequestHarness`), with row-count verification;
 * - controlled Central peer: `stamps`, `floors` and reply/setup modes are snapshotted and restored
 *   alongside SQLite (and cleared on `resetRequestHarness`); observation arrays are sliced per request;
 * - browser cookie jar: cleared before every restore/setup and verified empty;
 * - deferred work: settled before every reset or restore so no write lands in the next case;
 * - request limiters: address-keyed limiters use fresh per-case `caseId` browser addresses; user-keyed
 *   `/api/ui/compose` limiters on workerd always build a cold native baseline with fresh person IDs;
 * - id source, clock: monotonic IDs; any fixture clock or host `POST /__auth-proof/set-clock` change
 *   invalidates the harness baseline and rebuilds natively;
 * - TOTP/passkey/OAuth state: TOTP is hydrated from an opaque cloned snapshot per case; passkey,
 *   OAuth2, machine and callback ceremonies run fresh per case.
 * A failed restore quarantines the cached baseline; a group that throws, or a failed reset or
 * health probe, closes and discards this host so the next group starts a fresh one.
 */
export interface SharedRequestHarness {
	readonly acquire: () => Promise<RequestHarness>;
	/** Call after each group: resets storage, or discards the host when the group failed. */
	readonly release: (outcome: 'passed' | 'failed') => Promise<void>;
	readonly close: () => Promise<void>;
}

export function createSharedRequestHarness(): SharedRequestHarness {
	let current: RequestHarness | undefined;
	async function discard(): Promise<void> {
		const harness = current;
		current = undefined;
		await harness?.close();
	}
	return {
		async acquire(): Promise<RequestHarness> {
			if (current === undefined) {
				current = await startLocalAuthHarness(createFuzzMachineOptions());
				// A central that confirms organization setup, as the permanent provisioning tests use
				// (controlled-central-provisioning.ts), so no answer is 503 "setting up".
				current.centralProvisioning.replyWith('provisioned');
			}
			return current;
		},
		async release(outcome): Promise<void> {
			if (current === undefined) return;
			if (outcome === 'failed') {
				await discard();
				return;
			}
			try {
				await resetRequestHarness(current);
				const probe = await current.auth('/__auth-proof/deferred-work');
				if (!probe.ok) throw new Error('S2 shared-host health probe failed');
			} catch (error) {
				await discard();
				throw error;
			}
		},
		close: discard,
	};
}

/**
 * Design B: one shared host per caller. Groups of different callers run on different hosts at the
 * same time; groups of one caller queue on its host, so a host never serves two groups at once.
 * With `concurrent: false` every caller queues on one host (Design A).
 */
export interface CallerHarnessLanes<Caller extends string> {
	readonly run: <Result>(
		caller: Caller,
		work: (harness: RequestHarness) => Promise<Result>,
	) => Promise<Result>;
	readonly close: () => Promise<void>;
}

export function createCallerHarnessLanes<Caller extends string>(
	callers: readonly Caller[],
	options: { readonly concurrent: boolean },
): CallerHarnessLanes<Caller> {
	const laneFor = (caller: Caller): string => (options.concurrent ? caller : 'one-host');
	const lanes = new Map(
		callers.map((caller) => [
			laneFor(caller),
			{ host: createSharedRequestHarness(), queue: Promise.resolve() as Promise<unknown> },
		]),
	);
	return {
		run(caller, work) {
			const lane = lanes.get(laneFor(caller));
			if (lane === undefined) throw new Error(`No host lane for caller ${caller}`);
			const turn = lane.queue.then(async () => {
				const harness = await lane.host.acquire();
				let outcome: 'passed' | 'failed' = 'failed';
				try {
					const result = await work(harness);
					outcome = 'passed';
					return result;
				} finally {
					await lane.host.release(outcome);
				}
			});
			lane.queue = turn.catch(() => undefined);
			return turn;
		},
		async close(): Promise<void> {
			await Promise.all([...lanes.values()].map(async (lane) => lane.host.close()));
		},
	};
}
