import * as hegel from '@hegeldev/hegel';
import { expect, vi } from 'vitest';

import { boundShrinking, fuzzSettings } from '#sign-in-test-support/fuzz/fuzz-settings';
import type {
	OrganizationProjection,
	OrganizationReceipt,
} from '#sign-in-test-support/fuzz/organization-model';
import {
	createOrganizationSequenceHost,
	createSharedOrganizationSequenceHost,
	type OrganizationSequenceHost,
} from '#sign-in-test-support/fuzz/organization-sequence-host';
import type { StorageTestLeg } from '#sign-in-test-support/storage-cases/dual-storage-test-host';
import { storageCaseOwnerEmail } from '#sign-in-test-support/storage-cases/storage-case-context';
import { initialSignInTestTime } from '#sign-in-test-support/test-fixtures/controlled-sign-in-time';

interface ParityRunResult {
	readonly initial: OrganizationProjection;
	readonly receipts: readonly OrganizationReceipt[];
}

async function runDeterministicSequence(
	host: OrganizationSequenceHost,
	includeExpiryPollution: boolean,
): Promise<ParityRunResult> {
	const initial = await host.reset();
	const owner = initial.people.find((person) => person.email === storageCaseOwnerEmail);
	const member = initial.people.find((person) => person.email !== storageCaseOwnerEmail);
	if (owner === undefined || member === undefined)
		throw new Error('S3 parity proof requires seeded owner and member');

	const receipts: OrganizationReceipt[] = [];
	const ownerSession = await host.execute({ kind: 'create-session', personId: owner.id });
	receipts.push(ownerSession);
	if (ownerSession.created.kind !== 'session')
		throw new Error('S3 parity proof owner session creation failed');

	const createdOrg = await host.execute({
		kind: 'create-organization',
		actorSessionId: ownerSession.created.id,
	});
	receipts.push(createdOrg);
	if (createdOrg.created.kind !== 'organization')
		throw new Error('S3 parity proof organization creation failed');

	const invited = await host.execute({
		kind: 'invite',
		actorSessionId: ownerSession.created.id,
		organizationId: createdOrg.created.id,
		personId: member.id,
	});
	receipts.push(invited);
	if (invited.created.kind !== 'invitation')
		throw new Error('S3 parity proof invitation creation failed');

	const memberSession = await host.execute({ kind: 'create-session', personId: member.id });
	receipts.push(memberSession);
	if (memberSession.created.kind !== 'session')
		throw new Error('S3 parity proof member session creation failed');

	const accepted = await host.execute({
		kind: 'accept',
		actorSessionId: memberSession.created.id,
		invitationId: invited.created.id,
	});
	receipts.push(accepted);

	if (includeExpiryPollution) {
		const expired = await host.execute({
			kind: 'expire-session',
			sessionId: memberSession.created.id,
		});
		receipts.push(expired);
	}
	return { initial, receipts };
}

interface ControlledStallGate {
	readonly entered: PromiseWithResolvers<void>;
	readonly release: PromiseWithResolvers<void>;
}

function createControlledStallGate(): ControlledStallGate {
	return {
		entered: Promise.withResolvers<void>(),
		release: Promise.withResolvers<void>(),
	};
}

/**
 * Qualification proof for `createSharedOrganizationSequenceHost` on a storage leg:
 * - Warm checkout after a polluted sequence matches a separately booted cold host on exact seeded
 *   person IDs, created entity IDs, timestamps, and projections (P1-3);
 * - Injected `clear()` failure disposes the backing host and hands the next caller a fresh host (P1-3, P1-4);
 * - Injected `reset()` failure during a Hegel campaign invalidates the backing host immediately so
 *   zero shrink replays touch the poisoned host, and the next caller gets a fresh host (P1-4);
 * - An abandoned checkout, stalled acquisition, or stalled release is detached non-blockingly so the
 *   next caller immediately gets a clean replacement host and late settlement never clobbers it (P1-4, R2-P1-2).
 */
export async function expectOrganizationSequenceHostIsolation(leg: StorageTestLeg): Promise<void> {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(initialSignInTestTime);

	let failNextClear = false;
	let failNextReset = false;
	let resetHookAttempts = 0;
	let acquireStall: ControlledStallGate | null = null;
	let clearStall: ControlledStallGate | null = null;

	const lease = createSharedOrganizationSequenceHost({
		leg,
		setNativeTime: (milliseconds): void => {
			vi.setSystemTime(milliseconds);
		},
		async beforeAcquire(): Promise<void> {
			if (acquireStall === null) return;
			const gate = acquireStall;
			acquireStall = null;
			gate.entered.resolve();
			await gate.release.promise;
		},
		beforeReset(): void {
			if (failNextReset) {
				resetHookAttempts += 1;
				failNextReset = false;
				throw new Error('Injected S3 reset failure');
			}
		},
		async beforeClear(): Promise<void> {
			if (clearStall !== null) {
				const gate = clearStall;
				clearStall = null;
				gate.entered.resolve();
				await gate.release.promise;
				return;
			}
			if (failNextClear) {
				failNextClear = false;
				throw new Error('Injected S3 clear failure');
			}
		},
	});

	let coldHost: OrganizationSequenceHost | undefined;
	try {
		// 1. Pollute the warm host (tables, cookies, clock, requestNumber, ID sequence & issuedIds).
		let firstHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			firstHostId = host.hostId;
			await runDeterministicSequence(host, true);
		});

		// 2. Warm checkout after clear must reuse the same host and match a separately booted cold host byte for byte.
		let warmResult: ParityRunResult | undefined;
		await lease.withHost(async (host): Promise<void> => {
			expect(host.hostId).toBe(firstHostId);
			warmResult = await runDeterministicSequence(host, false);
		});

		coldHost = await createOrganizationSequenceHost({
			leg,
			setNativeTime: (milliseconds): void => {
				vi.setSystemTime(milliseconds);
			},
		});
		const coldResult = await runDeterministicSequence(coldHost, false);
		expect(warmResult).toBeDefined();
		expect(warmResult?.initial).toStrictEqual(coldResult.initial);
		expect(warmResult?.receipts).toStrictEqual(coldResult.receipts);

		// 3. Injected clear() failure must dispose the host so the next checkout boots a fresh host.
		failNextClear = true;
		await expect(
			lease.withHost(async (host): Promise<void> => {
				expect(host.hostId).toBe(firstHostId);
				await host.reset();
			}),
		).rejects.toThrow('Injected S3 clear failure');

		let afterClearFailureHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterClearFailureHostId = host.hostId;
			expect(afterClearFailureHostId).not.toBe(firstHostId);
			await host.reset();
		});

		// 4. Injected reset() failure inside a Hegel run must invalidate the host immediately before shrink replay.
		failNextReset = true;
		resetHookAttempts = 0;
		await expect(
			lease.withHost(async (host): Promise<void> => {
				expect(host.hostId).toBe(afterClearFailureHostId);
				await hegel.testAsync(
					boundShrinking(async (): Promise<void> => {
						await host.reset();
					}),
					fuzzSettings(5),
				);
			}),
		).rejects.toThrow('Injected S3 reset failure');
		expect(resetHookAttempts).toBe(1);

		let afterResetFailureHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterResetFailureHostId = host.hostId;
			expect(afterResetFailureHostId).not.toBe(afterClearFailureHostId);
			await host.reset();
		});

		// 5. An unsettled/aborted checkout must be forcibly discarded on next checkout instead of stranding callers.
		const enteredAbandoned = Promise.withResolvers<string>();
		const releaseAbandoned = Promise.withResolvers<void>();
		const abandonedOutcome = lease
			.withHost(async (host): Promise<void> => {
				enteredAbandoned.resolve(host.hostId);
				await releaseAbandoned.promise;
			})
			.then(
				() => ({ kind: 'settled' as const }),
				() => ({ kind: 'settled' as const }),
			);
		const abandonedHostId = await enteredAbandoned.promise;
		expect(abandonedHostId).toBe(afterResetFailureHostId);

		let afterAbandonedHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterAbandonedHostId = host.hostId;
			expect(afterAbandonedHostId).not.toBe(abandonedHostId);
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		releaseAbandoned.resolve();
		expect(await abandonedOutcome).toEqual({ kind: 'settled' });

		// 6. R2-P1-2: stalled acquisition must be detached non-blockingly and late settlement must not clobber replacement.
		const stalledAcquireGate = createControlledStallGate();
		acquireStall = stalledAcquireGate;
		const stalledAcquireOutcome = lease
			.withHost(async (): Promise<void> => {
				throw new Error('Superseded S3 acquisition must never execute callback');
			})
			.then(
				() => 'resolved' as const,
				() => 'rejected' as const,
			);
		await stalledAcquireGate.entered.promise;

		let afterStalledAcquireHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterStalledAcquireHostId = host.hostId;
			expect(afterStalledAcquireHostId).not.toBe(afterAbandonedHostId);
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		stalledAcquireGate.release.resolve();
		expect(await stalledAcquireOutcome).toBe('rejected');

		// 7. R2-P1-2: stalled release must be detached non-blockingly and late settlement must not clobber replacement.
		const stalledClearGate = createControlledStallGate();
		clearStall = stalledClearGate;
		let stalledReleaseHostId = '';
		const stalledReleaseOutcome = lease
			.withHost(async (host): Promise<void> => {
				expect(host.hostId).toBe(afterStalledAcquireHostId);
				stalledReleaseHostId = host.hostId;
				await host.reset();
			})
			.then(
				() => 'resolved' as const,
				() => 'rejected' as const,
			);
		await stalledClearGate.entered.promise;

		let afterStalledReleaseHostId = '';
		await lease.withHost(async (host): Promise<void> => {
			afterStalledReleaseHostId = host.hostId;
			expect(afterStalledReleaseHostId).not.toBe(stalledReleaseHostId);
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
		stalledClearGate.release.resolve();
		expect(await stalledReleaseOutcome).toBe('resolved');

		// Confirm the replacement host stays warm and intact after late-settling release completed.
		await lease.withHost(async (host): Promise<void> => {
			expect(host.hostId).toBe(afterStalledReleaseHostId);
			const projection = await host.reset();
			expect(projection.people).toHaveLength(3);
		});
	} finally {
		try {
			await coldHost?.close();
			await lease.close();
		} finally {
			vi.useRealTimers();
		}
	}
}
