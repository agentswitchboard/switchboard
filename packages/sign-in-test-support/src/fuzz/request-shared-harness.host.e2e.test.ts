import {
	invitation,
	organization,
	personOrganizationAuthorizationRevisions,
	verification,
} from '@agent-collaboration/sign-in-core';
import { and, eq } from 'drizzle-orm';
import { afterAll, expect, it } from 'vitest';
import { z } from 'zod';

import { readCentralAcknowledgements } from '#sign-in-test-support/fuzz/central-acknowledgements';
import {
	baselineParityProbes,
	runBaselineParityProbe,
} from '#sign-in-test-support/fuzz/request-baseline-parity-probes';
import {
	createRequestCaseFixture,
	type RequestHarness,
} from '#sign-in-test-support/fuzz/request-case-fixture';
import {
	createCallerHarnessLanes,
	createSharedRequestHarness,
} from '#sign-in-test-support/fuzz/request-shared-harness';
import {
	readRequestStorageSnapshot,
	snapshotDigest,
} from '#sign-in-test-support/fuzz/request-storage-snapshot';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { initialSignInTestTime } from '#sign-in-test-support/test-fixtures/controlled-sign-in-time';

useControlledSignInClock();

const shared = createSharedRequestHarness();
afterAll(async () => shared.close());

async function spendSignInQuota(
	fixture: Awaited<ReturnType<typeof createRequestCaseFixture>>,
): Promise<number> {
	fixture.harness.useBrowser('quota-spender');
	let limited = 0;
	for (let attempt = 0; attempt < 40 && limited === 0; attempt += 1) {
		const response = await fixture.harness.auth('/api/auth/sign-in/social', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		});
		if (response.status === 429) limited = attempt + 1;
	}
	return limited;
}

it('S2 shared host: a spent request quota, stored rows and cookies do not reach the next case', async (): Promise<void> => {
	const host = await shared.acquire();
	let firstOutcome: 'passed' | 'failed' = 'failed';
	let firstPersonId = '';
	try {
		const first = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		firstPersonId = first.context.personId;
		// The limiter is live and stateful on this host: the spender's address is eventually limited.
		expect(await spendSignInQuota(first)).toBeGreaterThan(0);
		expect((await readRequestStorageSnapshot(host.database)).user?.length ?? 0).toBeGreaterThan(0);
		firstOutcome = 'passed';
	} finally {
		await shared.release(firstOutcome);
	}

	let secondOutcome: 'passed' | 'failed' = 'failed';
	try {
		const second = await createRequestCaseFixture({
			caller: 'member',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		// Restored storage: only this case's people exist, none of the first case's extra rows.
		const users = (await readRequestStorageSnapshot(host.database)).user ?? [];
		expect(
			users.map((row) => String(row.email)).toSorted((left, right) => left.localeCompare(right)),
		).toEqual(['fuzz-member@example.invalid', 'owner@example.invalid']);
		expect(second.context.personId).not.toBe(firstPersonId);
		// Reuse the SAME logical browser key ('quota-spender') to prove per-case caseId isolation.
		second.harness.useBrowser('quota-spender');
		const answer = await second.harness.auth('/api/auth/sign-in/social', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		});
		expect(answer.status).not.toBe(429);
		secondOutcome = 'passed';
	} finally {
		await shared.release(secondOutcome);
	}
});

it('S2 shared host: a failed group discards the host and the next group starts a fresh one', async (): Promise<void> => {
	const before = await shared.acquire();
	await shared.release('failed');
	const after = await shared.acquire();
	let outcome: 'passed' | 'failed' = 'failed';
	try {
		expect(after).not.toBe(before);
		outcome = 'passed';
	} finally {
		await shared.release(outcome);
	}
});

type Lane = 'owner' | 'member';

/** Both lanes are inside their work at once before either proceeds: the overlap is coordinated, not hoped for. */
function createBarrier(parties: number): () => Promise<void> {
	const arrived = Promise.withResolvers<void>();
	let count = 0;
	return async (): Promise<void> => {
		count += 1;
		if (count === parties) arrived.resolve();
		await arrived.promise;
	};
}

it('S2 caller lanes: overlapping lanes keep their own database, sessions and request quota', async (): Promise<void> => {
	const lanes = createCallerHarnessLanes(['owner', 'member'] as const, { concurrent: true });
	const bothInside = createBarrier(2);
	const ownerSpentQuota = Promise.withResolvers<number>();
	try {
		const observe = async (
			lane: Lane,
			host: RequestHarness,
		): Promise<{
			readonly host: RequestHarness;
			readonly people: readonly string[];
			readonly sessions: readonly string[];
			readonly limited: number;
			readonly firstAnswer: number;
		}> => {
			const fixture = await createRequestCaseFixture({
				caller: lane,
				path: '/api/auth/get-session',
				existingHarness: host,
			});
			await bothInside();
			const snapshot = await readRequestStorageSnapshot(host.database);
			const people = (snapshot.user ?? []).map((row) => String(row.id));
			const sessions = (snapshot.session ?? []).map((row) => String(row.id));
			let limited = 0;
			let firstAnswer = 0;
			if (lane === 'owner') {
				// The owner lane spends its sign-in quota on a browser name the member lane also uses.
				limited = await spendSignInQuota(fixture);
				ownerSpentQuota.resolve(limited);
			} else {
				await ownerSpentQuota.promise;
				fixture.harness.useBrowser('quota-spender');
				firstAnswer = (
					await fixture.harness.auth('/api/auth/sign-in/social', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: '{}',
					})
				).status;
			}
			return { host, people, sessions, limited, firstAnswer };
		};
		const [owner, member] = await Promise.all([
			lanes.run('owner', async (host) => observe('owner', host)),
			lanes.run('member', async (host) => observe('member', host)),
		]);
		// Two hosts and two databases: no person or session of one lane is in the other.
		expect(owner.host).not.toBe(member.host);
		expect(Object.is(owner.host.database, member.host.database)).toBe(false);
		expect(owner.people.length).toBeGreaterThan(0);
		expect(member.people.length).toBeGreaterThan(0);
		expect(owner.people.filter((id) => member.people.includes(id))).toEqual([]);
		expect(owner.sessions.filter((id) => member.sessions.includes(id))).toEqual([]);
		// The owner lane spent a quota to a 429; the member lane's same browser name is not limited.
		expect(owner.limited).toBeGreaterThan(0);
		expect(member.firstAnswer).not.toBe(429);
	} finally {
		await lanes.close();
	}
});

it('S2 caller lanes: a failed lane is replaced while the other lane keeps its host', async (): Promise<void> => {
	const lanes = createCallerHarnessLanes(['owner', 'member'] as const, { concurrent: true });
	try {
		const hostOf = async (lane: Lane): Promise<RequestHarness> =>
			lanes.run(lane, async (host) => host);
		const [firstOwner, firstMember] = await Promise.all([hostOf('owner'), hostOf('member')]);
		// The owner lane's work throws; the member lane's succeeds at the same time.
		const [failed, kept] = await Promise.allSettled([
			lanes.run('owner', async () => {
				throw new Error('owner lane work failed');
			}),
			lanes.run('member', async (host) => host),
		]);
		expect(failed.status).toBe('rejected');
		expect(kept.status === 'fulfilled' ? kept.value : undefined).toBe(firstMember);
		// Next turn: the failed lane starts a fresh host; the other still has the same one, usable.
		const [secondOwner, secondMember] = await Promise.all([hostOf('owner'), hostOf('member')]);
		expect(secondOwner).not.toBe(firstOwner);
		expect(secondMember).toBe(firstMember);
		const fixture = await createRequestCaseFixture({
			caller: 'member',
			path: '/api/auth/get-session',
			existingHarness: secondMember,
		});
		expect(fixture.sessionId).not.toBeNull();
	} finally {
		await lanes.close();
	}
});

it('S2 baseline restore: destructive mutations are erased and restored to exact snapshotDigest equality', async (): Promise<void> => {
	const host = await shared.acquire();
	let outcome: 'passed' | 'failed' = 'failed';
	try {
		const first = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		const baselineDigest = snapshotDigest(await readRequestStorageSnapshot(host.database));

		// Mutate storage destructively: add an extra verification row, rename an organization, and delete an invitation.
		await host.database.insert(verification).values({
			id: controlledSignInIds.nextId(),
			identifier: 'destructive-mutation-probe',
			value: '{"mutated":true}',
			expiresAt: new Date(controlledSignInClock.now() + 60_000),
			createdAt: new Date(controlledSignInClock.now()),
			updatedAt: new Date(controlledSignInClock.now()),
		});
		await host.database
			.update(organization)
			.set({ name: 'Mutated organization name' })
			.where(eq(organization.id, first.context.organizationId));
		await host.database.delete(invitation).where(eq(invitation.id, first.context.invitationId));

		expect(snapshotDigest(await readRequestStorageSnapshot(host.database))).not.toBe(
			baselineDigest,
		);

		const restored = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		expect(restored.context.personId).toBe(first.context.personId);
		expect(restored.sessionId).toBe(first.sessionId);
		expect(snapshotDigest(await readRequestStorageSnapshot(host.database))).toBe(baselineDigest);
		outcome = 'passed';
	} finally {
		await shared.release(outcome);
	}
});

it('S2 baseline restore: cold vs warm restored cases have full campaign oracle and column-level parity', async (): Promise<void> => {
	const host = await shared.acquire();
	let outcome: 'passed' | 'failed' = 'failed';
	try {
		// Prime the shared harness's native baseline once so warm probes exercise the restore path.
		const primed = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		for (const probe of baselineParityProbes) {
			const cold = await runBaselineParityProbe({ host, probe, forceColdBaseline: true });
			const warm = await runBaselineParityProbe({ host, probe, forceColdBaseline: false });
			expect(warm, probe.name).toStrictEqual(cold);
			expect(warm.hasSession, probe.name).toBe(probe.caller !== 'signed-out');
		}
		// Confirm forceColdBaseline and authenticated compose probes never overwrote the primed cache.
		const afterWarm = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		expect(afterWarm.context.personId).toBe(primed.context.personId);
		outcome = 'passed';
	} finally {
		await shared.release(outcome);
	}
});

it('S2 composer quota isolation: exhausting Case 1 /api/ui/compose budget does not mask Case 2 validation', async (): Promise<void> => {
	const host = await shared.acquire();
	let outcome: 'passed' | 'failed' = 'failed';
	try {
		const primed = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		const first = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/ui/compose',
			existingHarness: host,
		});
		expect(first.context.personId).not.toBe(primed.context.personId);

		const sendMalformedCompose = async (
			fixture: Awaited<ReturnType<typeof createRequestCaseFixture>>,
		): Promise<number> => {
			const response = await fixture.harness.auth('/api/ui/compose', {
				method: 'POST',
				headers: {
					origin: new URL(fixture.harness.issuer).origin,
					'content-type': 'application/json',
					cookie: fixture.cookie,
				},
				body: '{bad',
			});
			await response.body?.cancel();
			return response.status;
		};

		if (host.signInHost === 'cloudflare') {
			// Negative control: the workerd isolate composer limiter enforces 20 req/60s per userId.
			let limitedAttempt = 0;
			for (let attempt = 1; attempt <= 25 && limitedAttempt === 0; attempt += 1) {
				const status = await sendMalformedCompose(first);
				if (status === 429) limitedAttempt = attempt;
				else expect(status, `attempt ${String(attempt)} before limit`).toBe(400);
			}
			expect(limitedAttempt).toBe(21);
		} else {
			expect(await sendMalformedCompose(first)).toBe(400);
		}

		// Case 2 gets a fresh person ID and reaches its specific 400 malformed-JSON validation (not 429).
		const second = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/ui/compose',
			existingHarness: host,
		});
		expect(second.context.personId).not.toBe(first.context.personId);
		expect(second.context.personId).not.toBe(primed.context.personId);
		expect(await sendMalformedCompose(second)).toBe(400);

		// Primed warm baseline for non-compose routes remains intact.
		const afterCompose = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		expect(afterCompose.context.personId).toBe(primed.context.personId);
		outcome = 'passed';
	} finally {
		await shared.release(outcome);
	}
});

it('S2 Central floor isolation: member removal in Case 1 does not bleed a raised floor into restored Case 2', async (): Promise<void> => {
	const host = await shared.acquire();
	let outcome: 'passed' | 'failed' = 'failed';
	try {
		const readPersonFence = async (
			organizationId: string,
			personId: string,
		): Promise<{
			readonly revision: number;
			readonly state: string;
			readonly acknowledgedRevision: number;
		}> => {
			const rows = await host.database
				.select({
					revision: personOrganizationAuthorizationRevisions.revision,
					state: personOrganizationAuthorizationRevisions.state,
					acknowledgedRevision: personOrganizationAuthorizationRevisions.acknowledgedRevision,
				})
				.from(personOrganizationAuthorizationRevisions)
				.where(
					and(
						eq(personOrganizationAuthorizationRevisions.organizationId, organizationId),
						eq(personOrganizationAuthorizationRevisions.personId, personId),
					),
				);
			expect(rows).toHaveLength(1);
			const row = rows[0];
			if (row === undefined) throw new Error('Expected person authorization revision row');
			return row;
		};

		const removeMemberAndObserve = async (
			fixture: Awaited<ReturnType<typeof createRequestCaseFixture>>,
		): Promise<{
			readonly beforeFence: {
				readonly revision: number;
				readonly state: string;
				readonly acknowledgedRevision: number;
			};
			readonly afterFence: {
				readonly revision: number;
				readonly state: string;
				readonly acknowledgedRevision: number;
			};
			readonly personAck: { readonly revision: number; readonly acknowledgedRevision: number };
		}> => {
			const beforeFence = await readPersonFence(
				fixture.context.organizationId,
				fixture.context.memberId,
			);
			const exchangesBefore = host.centralProvisioning.exchanges.length;
			const response = await fixture.harness.auth('/api/auth/organization/remove-member', {
				method: 'POST',
				headers: { 'content-type': 'application/json', cookie: fixture.cookie },
				body: JSON.stringify({
					organizationId: fixture.context.organizationId,
					memberIdOrEmail: 'fuzz-member@example.invalid',
				}),
			});
			expect(response.status).toBe(200);
			await response.body?.cancel();
			await fixture.harness.settleDeferredWork();
			const afterFence = await readPersonFence(
				fixture.context.organizationId,
				fixture.context.memberId,
			);
			const personAcks = readCentralAcknowledgements(
				host.centralProvisioning.exchanges.slice(exchangesBefore),
			).filter((ack) => ack.kind === 'person');
			expect(personAcks).toHaveLength(1);
			const personAck = personAcks[0];
			if (personAck === undefined) throw new Error('Expected Central person ACK');
			return {
				beforeFence,
				afterFence,
				personAck: {
					revision: personAck.revision,
					acknowledgedRevision: personAck.acknowledgedRevision,
				},
			};
		};

		// Cold control establishes expected baseline (1 -> 2, active -> inactive, Central ACK 2).
		const coldFixture = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/organization/remove-member',
			existingHarness: host,
			forceColdBaseline: true,
		});
		const coldResult = await removeMemberAndObserve(coldFixture);
		expect(coldResult.beforeFence).toEqual({
			revision: 1,
			state: 'active',
			acknowledgedRevision: 1,
		});
		expect(coldResult.afterFence).toEqual({
			revision: 2,
			state: 'inactive',
			acknowledgedRevision: 2,
		});
		expect(coldResult.personAck).toEqual({ revision: 2, acknowledgedRevision: 2 });

		// Warm Case 1 primes baseline, removes member, and drives Central's floor to 2.
		const firstWarm = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/organization/remove-member',
			existingHarness: host,
		});
		const firstWarmResult = await removeMemberAndObserve(firstWarm);
		expect(firstWarmResult).toStrictEqual(coldResult);

		// Warm Case 2 restores SQLite + Central peer state for the same organization/person pair.
		const secondWarm = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/organization/remove-member',
			existingHarness: host,
		});
		expect(secondWarm.context.organizationId).toBe(firstWarm.context.organizationId);
		expect(secondWarm.context.memberId).toBe(firstWarm.context.memberId);

		// Direct Central floor witness: pushing rev 1 must ACK 1 (never 2 from Case 1).
		const floorProbe = await host.centralProvisioning.fetch(
			new Request('http://central.invalid/internal/organization-authorization-revisions', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					kind: 'person',
					organizationId: secondWarm.context.organizationId,
					personId: secondWarm.context.memberId,
					subjectId: secondWarm.context.memberId,
					revision: 1,
					state: 'active',
				}),
			}),
		);
		expect(floorProbe.status).toBe(200);
		expect(
			z.strictObject({ acknowledgedRevision: z.number().int() }).parse(await floorProbe.json()),
		).toEqual({ acknowledgedRevision: 1 });

		const secondWarmResult = await removeMemberAndObserve(secondWarm);
		expect(secondWarmResult).toStrictEqual(coldResult);
		outcome = 'passed';
	} finally {
		await shared.release(outcome);
	}
});

it('S2 baseline restore: moving the real host clock via POST /__auth-proof/set-clock invalidates and rebuilds natively', async (): Promise<void> => {
	const host = await shared.acquire();
	let outcome: 'passed' | 'failed' = 'failed';
	let clockMoved = false;
	try {
		const initial = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		const reused = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		expect(reused.context.personId).toBe(initial.context.personId);

		const advancedMs = initialSignInTestTime + 60_000;
		const moved = await host.auth('/__auth-proof/set-clock', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ milliseconds: advancedMs }),
		});
		expect(moved.status).toBe(200);
		clockMoved = true;
		expect(host.currentHostClockMs()).toBe(advancedMs);

		const rebuilt = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		expect(rebuilt.context.personId).not.toBe(initial.context.personId);
		expect(rebuilt.sessionId).not.toBeNull();
		expect(rebuilt.sessionId).not.toBe(initial.sessionId);

		const reusedRebuilt = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		expect(reusedRebuilt.context.personId).toBe(rebuilt.context.personId);

		// Restore host clock back to the test suite's deterministic epoch before releasing the host.
		const restoredClock = await host.auth('/__auth-proof/set-clock', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ milliseconds: initialSignInTestTime }),
		});
		expect(restoredClock.status).toBe(200);
		clockMoved = false;
		expect(host.currentHostClockMs()).toBe(initialSignInTestTime);
		outcome = 'passed';
	} finally {
		if (clockMoved) outcome = 'failed';
		await shared.release(outcome);
	}
});
