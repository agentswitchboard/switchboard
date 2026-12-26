import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import { epochMillisecondsSchema, uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import {
	decideMcpSessionMint,
	type McpSessionMintDecision,
} from '#sign-in-core/mcp-portal-mint/mcp-session-mint-route';

const settings = { testCases: 400, derandomize: true, database: hegel.Database.disabled };
const issuer = 'https://sign-in.example.invalid';
const machineAudience = 'https://central.example.invalid/machine';
const organizationId = '019a3dce-2000-7000-8000-000000000001';
const workspaceId = '019a3dce-2000-7000-8000-000000000002';
const machineId = '019a3dce-2000-7000-8000-000000000003';
const enrollmentId = '019a3dce-2000-7000-8000-000000000004';
const body = {
	centralSessionId: '019a3dce-2000-7000-8000-0000000000ab',
	routerRunId: '019a3dce-2000-7000-8000-0000000000cd',
};

/** One mint of a machine whose token lives `[start - tokenAge, tokenExp)`. */
function mint(props: {
	readonly method: string;
	readonly headers: Headers;
	readonly body: unknown;
	readonly organizationSegment: string;
	readonly tokenVerifies: boolean;
	readonly limited: boolean;
	readonly enrollmentRefused: boolean;
	readonly accessTokenSeconds: number;
	readonly start: number;
	readonly tokenIat: number;
	readonly tokenExp: number;
	readonly decidedAt: number;
	readonly grantExpiresAt: number;
	readonly iat: number;
}): Promise<McpSessionMintDecision> {
	let seconds = props.start;
	return decideMcpSessionMint({
		method: props.method,
		headers: props.headers,
		route: {
			kind: 'machine-session',
			organizationSegment: props.organizationSegment,
			workspaceSegment: workspaceId,
		},
		readBody: async () => ({ kind: 'json', value: props.body }),
		configuration: { issuer, accessTokenSeconds: props.accessTokenSeconds },
		machineAudience,
		ports: {
			clock: { now: () => epochMillisecondsSchema.parse(seconds * 1000) },
			ids: { nextId: () => uuid7Schema.parse('019a3dce-2000-7000-8000-000000000005') },
			chargeRequestLimit: async () =>
				props.limited ? { kind: 'limited', retryAfterSeconds: 60 } : { kind: 'allowed' },
			verifyMachineToken: async () =>
				props.tokenVerifies
					? {
							kind: 'verified',
							payload: {
								iss: issuer,
								sub: enrollmentId,
								aud: machineAudience,
								iat: props.tokenIat,
								exp: props.tokenExp,
								client_id: enrollmentId,
								azp: enrollmentId,
								principal: { kind: 'machine', machine_id: machineId, enrollment_id: enrollmentId },
								organization_id: organizationId,
								grant_expires_at: props.tokenExp,
							},
						}
					: { kind: 'refused' },
			async decideEnrollment() {
				seconds = props.iat;
				if (props.enrollmentRefused) return { kind: 'refused' };
				const { decidedAt, grantExpiresAt } = props;
				return { kind: 'granted', machineId, decidedAt, grantExpiresAt };
			},
		},
	});
}

/** Counts each reached outcome, so a run that never got to one fails instead of passing. */
function reachCounter(): { readonly reach: (bin: string) => void; readonly bins: () => string[] } {
	const counts = new Map<string, number>();
	return {
		reach(bin): void {
			counts.set(bin, (counts.get(bin) ?? 0) + 1);
		},
		bins: () => [...counts.keys()].toSorted(),
	};
}

it('Hegel: a token ends with the shortest of its limit, the machine token and the grant, or is not minted', async () => {
	const reached = reachCounter();
	await hegel.testAsync(async (trial) => {
		const start = 1_800_000_000;
		// Each end is drawn near the mint or an hour out, so every one is the shortest in some cases.
		const lifetime = (minValue: number): number =>
			trial.draw(
				generators.oneOf(
					generators.sampledFrom([3600]),
					generators.integers({ minValue, maxValue: 500 }),
				),
			);
		const delay = trial.draw(
			generators.oneOf(
				generators.sampledFrom([0, 1, 59, 60, 61]),
				generators.integers({ minValue: 0, maxValue: 90 }),
			),
		);
		const tokenExp = start + lifetime(1);
		const decidedAt = start + trial.draw(generators.integers({ minValue: -5, maxValue: 100 }));
		const grantExpiresAt = decidedAt + lifetime(-5);
		const accessTokenSeconds = trial.draw(
			generators.oneOf(
				generators.sampledFrom([300]),
				generators.integers({ minValue: 1, maxValue: 600 }),
			),
		);
		const iat = start + delay;
		const decision = await mint({
			method: 'POST',
			headers: new Headers({
				authorization: 'Bearer machine-token',
				'content-type': 'application/json',
			}),
			body,
			organizationSegment: organizationId,
			tokenVerifies: true,
			limited: false,
			enrollmentRefused: false,
			accessTokenSeconds,
			start,
			tokenIat: start,
			tokenExp,
			decidedAt,
			grantExpiresAt,
			iat,
		});
		const decisionHolds =
			decidedAt <= iat + 5 &&
			iat <= decidedAt + 60 &&
			grantExpiresAt > iat &&
			grantExpiresAt > decidedAt;
		if (!decisionHolds) {
			expect(decision).toEqual({ kind: 'refuse', reason: 'authorization-unavailable' });
			reached.reach('decision no longer holds');
			return;
		}
		if (tokenExp <= iat) {
			expect(decision).toEqual({ kind: 'refuse', reason: 'machine-token-invalid' });
			reached.reach('machine token ended');
			return;
		}
		if (decision.kind !== 'authorized') throw new Error(`Refused a valid mint: ${decision.reason}`);
		const limit = iat + (accessTokenSeconds < 300 ? accessTokenSeconds : 300);
		const [shortest] = [limit, tokenExp, grantExpiresAt].toSorted((left, right) => left - right);
		expect(decision.claims.iat).toBe(iat);
		expect(decision.claims.exp).toBe(shortest);
		expect(decision.claims.exp - iat).toBeGreaterThan(0);
		expect(decision.claims.exp - iat).toBeLessThanOrEqual(300);
		if (shortest === limit)
			reached.reach(accessTokenSeconds < 300 ? 'deployment limit' : 'five-minute limit');
		if (shortest === tokenExp) reached.reach('machine token end');
		if (shortest === grantExpiresAt) reached.reach('grant end');
	}, settings);
	expect(reached.bins()).toEqual([
		'decision no longer holds',
		'deployment limit',
		'five-minute limit',
		'grant end',
		'machine token end',
		'machine token ended',
	]);
});

/** Each fault with the answer the contract gives it, in the contract's order: the first one wins. */
const orderedFaults = [
	{ fault: 'method', reason: 'method-not-allowed' },
	{ fault: 'upgrade', reason: 'upgrade-refused' },
	{ fault: 'cookie', reason: 'credential-ambiguous' },
	{ fault: 'dpop', reason: 'credential-ambiguous' },
	{ fault: 'origin', reason: 'browser-context-refused' },
	{ fault: 'fetch-metadata', reason: 'browser-context-refused' },
	{ fault: 'credential', reason: 'machine-token-invalid' },
	{ fault: 'content-type', reason: 'content-type-refused' },
	{ fault: 'body', reason: 'invalid-request' },
	{ fault: 'token', reason: 'machine-token-invalid' },
	{ fault: 'limit', reason: 'rate-limited' },
	{ fault: 'organization', reason: 'organization-refused' },
	{ fault: 'enrollment', reason: 'enrollment-refused' },
] as const;
type Fault = (typeof orderedFaults)[number]['fault'];

it('Hegel: of any combination of faults the first in the contract order is the answer', async () => {
	const reached = reachCounter();
	await hegel.testAsync(async (trial) => {
		// The first fault is drawn directly, then any later ones: late faults are reached as often.
		const first = trial.draw(generators.integers({ minValue: 0, maxValue: orderedFaults.length }));
		const faults = new Set<Fault>();
		for (const [index, { fault }] of orderedFaults.entries())
			if (index === first || (index > first && trial.draw(generators.booleans())))
				faults.add(fault);
		const headers = new Headers({
			authorization: 'Bearer machine-token',
			'content-type': 'application/json',
		});
		if (faults.has('upgrade')) headers.set('upgrade', 'websocket');
		if (faults.has('cookie')) headers.set('cookie', 'session=x');
		if (faults.has('dpop')) headers.set('dpop', 'proof');
		if (faults.has('origin')) headers.set('origin', issuer);
		if (faults.has('fetch-metadata')) headers.set('sec-fetch-dest', 'empty');
		if (faults.has('credential')) headers.set('authorization', 'Bearer a, Bearer b');
		if (faults.has('content-type')) headers.set('content-type', 'text/plain');
		const start = 1_800_000_000;
		const decision = await mint({
			method: faults.has('method') ? 'PUT' : 'POST',
			headers,
			body: faults.has('body') ? { ...body, machineId } : body,
			organizationSegment: faults.has('organization') ? workspaceId : organizationId,
			tokenVerifies: !faults.has('token'),
			limited: faults.has('limit'),
			enrollmentRefused: faults.has('enrollment'),
			accessTokenSeconds: 300,
			start,
			tokenIat: start,
			tokenExp: start + 3600,
			decidedAt: start,
			grantExpiresAt: start + 3600,
			iat: start,
		});
		const expected = orderedFaults.find(({ fault }) => faults.has(fault));
		if (expected === undefined) {
			expect(decision.kind).toBe('authorized');
			reached.reach('no fault');
			return;
		}
		// A request that proved no machine is counted by address, so there the limit answers first.
		const unproven = expected.reason === 'machine-token-invalid' && faults.has('limit');
		expect(decision).toMatchObject({
			kind: 'refuse',
			reason: unproven ? 'rate-limited' : expected.reason,
		});
		reached.reach(expected.fault);
	}, settings);
	expect(reached.bins()).toEqual(
		['no fault', ...orderedFaults.map(({ fault }) => fault)].toSorted(),
	);
});
