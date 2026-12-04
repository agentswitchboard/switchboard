import {
	epochMillisecondsSchema,
	invitation,
	organization,
	verification,
} from '@agent-collaboration/sign-in-core';
import { eq } from 'drizzle-orm';
import { afterAll, expect, it, vi } from 'vitest';

import { readCentralAcknowledgements } from '#sign-in-test-support/fuzz/central-acknowledgements';
import {
	createRequestCaseFixture,
	type RequestCaller,
	type RequestHarness,
} from '#sign-in-test-support/fuzz/request-case-fixture';
import {
	assertRequestDisclosure,
	observeRequestAnswer,
} from '#sign-in-test-support/fuzz/request-disclosure';
import type { GeneratedRequest } from '#sign-in-test-support/fuzz/request-families/index';
import { assertRequestRefusalEffects } from '#sign-in-test-support/fuzz/request-refusal-effects';
import {
	createCallerHarnessLanes,
	createSharedRequestHarness,
} from '#sign-in-test-support/fuzz/request-shared-harness';
import {
	readRequestStorageRowCounts,
	readRequestStorageSnapshot,
	snapshotDigest,
} from '#sign-in-test-support/fuzz/request-storage-snapshot';
import { routeClassification } from '#sign-in-test-support/fuzz/route-classification';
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
	const first = await createRequestCaseFixture({
		caller: 'owner',
		path: '/api/auth/get-session',
		existingHarness: host,
	});
	// The limiter is live and stateful on this host: the spender's address is eventually limited.
	expect(await spendSignInQuota(first)).toBeGreaterThan(0);
	expect((await readRequestStorageSnapshot(host.database)).user?.length ?? 0).toBeGreaterThan(0);
	await shared.release('passed');

	const second = await createRequestCaseFixture({
		caller: 'member',
		path: '/api/auth/get-session',
		existingHarness: host,
	});
	// Fresh storage: only this case's people exist, none of the first case's rows.
	const users = (await readRequestStorageSnapshot(host.database)).user ?? [];
	expect(
		users.map((row) => String(row.email)).toSorted((left, right) => left.localeCompare(right)),
	).toEqual(['fuzz-member@example.invalid', 'owner@example.invalid']);
	expect(second.context.personId).not.toBe(first.context.personId);
	// A fresh case has a fresh address, so it is not limited by the previous case's spent quota.
	second.harness.useBrowser('after-spend');
	const answer = await second.harness.auth('/api/auth/sign-in/social', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{}',
	});
	expect(answer.status).not.toBe(429);
	await shared.release('passed');
});

it('S2 shared host: a failed group discards the host and the next group starts a fresh one', async (): Promise<void> => {
	const before = await shared.acquire();
	await shared.release('failed');
	const after = await shared.acquire();
	expect(after).not.toBe(before);
	await shared.release('passed');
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
	} finally {
		await shared.release('passed');
	}
});

interface ParityProbe {
	readonly name: string;
	readonly caller: RequestCaller;
	readonly method: 'GET' | 'POST';
	readonly path: string;
	readonly buildRequest: (
		fixture: Awaited<ReturnType<typeof createRequestCaseFixture>>,
	) => GeneratedRequest;
}

interface ObservedParityOutcome {
	readonly status: number;
	readonly hasSession: boolean;
	readonly beforeCounts: Readonly<Record<string, number>>;
	readonly afterCounts: Readonly<Record<string, number>>;
	readonly errorShape: string | null;
}

function normalizedErrorShape(body: unknown): string | null {
	if (typeof body !== 'object' || body === null) return null;
	const code = Reflect.get(body, 'code');
	const error = Reflect.get(body, 'error');
	if (typeof code === 'string') return `code:${code}`;
	if (typeof error === 'string') return `error:${error}`;
	return null;
}

async function runParityProbe(props: {
	readonly host: RequestHarness;
	readonly probe: ParityProbe;
	readonly forceColdBaseline: boolean;
}): Promise<ObservedParityOutcome> {
	const { host, probe, forceColdBaseline } = props;
	const classification = routeClassification.find(
		(row) => row.method === probe.method && row.path === probe.path,
	);
	if (classification === undefined)
		throw new Error(`Missing route classification for ${probe.method} ${probe.path}`);

	const fixture = await createRequestCaseFixture({
		caller: probe.caller,
		path: probe.path,
		existingHarness: host,
		forceColdBaseline,
	});
	const request = probe.buildRequest(fixture);
	const before = await readRequestStorageSnapshot(fixture.harness.database);
	const beforeCounts = await readRequestStorageRowCounts(fixture.harness.database);
	const exchangesBefore = fixture.harness.centralProvisioning.exchanges.length;
	const response = await fixture.harness.auth(request.pathname, {
		...request.init,
		headers: {
			...Object.fromEntries(new Headers(request.init.headers)),
			cookie: fixture.cookie,
		},
	});
	const answer = await observeRequestAnswer(response);
	await fixture.harness.settleDeferredWork();
	const after = await readRequestStorageSnapshot(fixture.harness.database);
	const afterCounts = await readRequestStorageRowCounts(fixture.harness.database);

	assertRequestDisclosure({
		fixture,
		path: probe.path,
		request,
		answer,
		before,
		after,
	});
	if (answer.status >= 400 || answer.headers.get('location')?.includes('error=')) {
		assertRequestRefusalEffects({
			classification,
			fixture,
			before,
			after,
			request,
			answer,
			central: {
				acknowledgements: readCentralAcknowledgements(
					fixture.harness.centralProvisioning.exchanges.slice(exchangesBefore),
				),
			},
		});
	}
	return {
		status: answer.status,
		hasSession: fixture.sessionId !== null,
		beforeCounts,
		afterCounts,
		errorShape: normalizedErrorShape(answer.body),
	};
}

it('S2 baseline restore: cold vs warm restored cases have full oracle parity across callers and routes', async (): Promise<void> => {
	const host = await shared.acquire();
	try {
		// Prime the shared harness's native baseline once so warm probes exercise the restore path.
		const primed = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		const probes: readonly ParityProbe[] = [
			{
				name: 'GET /api/auth/get-session as owner',
				caller: 'owner',
				method: 'GET',
				path: '/api/auth/get-session',
				buildRequest: () => ({
					pathname: '/api/auth/get-session',
					label: 'owner-get-session',
					variant: { encoding: 'query', field: null, mutation: 'valid' },
					expectation: 'success-or-refusal',
					init: { method: 'GET' },
				}),
			},
			{
				name: 'GET /api/auth/get-session as member',
				caller: 'member',
				method: 'GET',
				path: '/api/auth/get-session',
				buildRequest: () => ({
					pathname: '/api/auth/get-session',
					label: 'member-get-session',
					variant: { encoding: 'query', field: null, mutation: 'valid' },
					expectation: 'success-or-refusal',
					init: { method: 'GET' },
				}),
			},
			{
				name: 'GET /api/auth/get-session as signed-out',
				caller: 'signed-out',
				method: 'GET',
				path: '/api/auth/get-session',
				buildRequest: () => ({
					pathname: '/api/auth/get-session',
					label: 'signed-out-get-session',
					variant: { encoding: 'query', field: null, mutation: 'valid' },
					expectation: 'success-or-refusal',
					init: { method: 'GET' },
				}),
			},
			{
				name: 'POST /api/auth/two-factor/verify-totp valid as owner',
				caller: 'owner',
				method: 'POST',
				path: '/api/auth/two-factor/verify-totp',
				buildRequest: (fixture) => ({
					pathname: '/api/auth/two-factor/verify-totp',
					label: 'owner-valid-totp',
					variant: { encoding: 'json', field: null, mutation: 'valid' },
					expectation: 'success-or-refusal',
					init: {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ code: fixture.context.totpCode }),
					},
				}),
			},
			{
				name: 'POST /api/auth/two-factor/verify-totp invalid as member',
				caller: 'member',
				method: 'POST',
				path: '/api/auth/two-factor/verify-totp',
				buildRequest: () => ({
					pathname: '/api/auth/two-factor/verify-totp',
					label: 'member-invalid-totp',
					variant: { encoding: 'json', field: 'code', mutation: 'near-valid' },
					expectation: 'success-or-refusal',
					init: {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ code: '000000' }),
					},
				}),
			},
			{
				name: 'POST /api/auth/organization/create refused as member',
				caller: 'member',
				method: 'POST',
				path: '/api/auth/organization/create',
				buildRequest: () => ({
					pathname: '/api/auth/organization/create',
					label: 'member-org-create-refusal',
					variant: { encoding: 'json', field: null, mutation: 'valid' },
					expectation: 'success-or-refusal',
					init: {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ name: 'Forbidden org', slug: 'forbidden-org' }),
					},
				}),
			},
			{
				name: 'POST /api/auth/organization/create permitted as owner',
				caller: 'owner',
				method: 'POST',
				path: '/api/auth/organization/create',
				buildRequest: () => ({
					pathname: '/api/auth/organization/create',
					label: 'owner-org-create',
					variant: { encoding: 'json', field: null, mutation: 'valid' },
					expectation: 'success-or-refusal',
					init: {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ name: 'Parity org', slug: 'parity-org' }),
					},
				}),
			},
		];

		for (const probe of probes) {
			const cold = await runParityProbe({ host, probe, forceColdBaseline: true });
			const warm = await runParityProbe({ host, probe, forceColdBaseline: false });
			expect(warm, probe.name).toStrictEqual(cold);
			expect(warm.hasSession, probe.name).toBe(probe.caller !== 'signed-out');
		}

		// Confirm warm probes kept using the originally primed baseline (forceColdBaseline never overwrote it).
		const afterWarm = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		expect(afterWarm.context.personId).toBe(primed.context.personId);
	} finally {
		await shared.release('passed');
	}
});

it('S2 baseline restore: advancing controlledSignInClock invalidates the cached baseline and rebuilds natively', async (): Promise<void> => {
	const host = await shared.acquire();
	const clockSpy = vi.spyOn(controlledSignInClock, 'now');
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

		// Advance clock within the same 30s TOTP step so native TOTP confirmation succeeds while capturedClockMs differs.
		clockSpy.mockReturnValue(epochMillisecondsSchema.parse(initialSignInTestTime + 1_000));
		const rebuilt = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		expect(rebuilt.context.personId).not.toBe(initial.context.personId);
		expect(rebuilt.sessionId).not.toBeNull();
		expect(rebuilt.sessionId).not.toBe(initial.sessionId);

		// Subsequent call at the new clock reuses the newly rebuilt baseline.
		const reusedRebuilt = await createRequestCaseFixture({
			caller: 'owner',
			path: '/api/auth/get-session',
			existingHarness: host,
		});
		expect(reusedRebuilt.context.personId).toBe(rebuilt.context.personId);
	} finally {
		clockSpy.mockRestore();
		await shared.release('passed');
	}
});
