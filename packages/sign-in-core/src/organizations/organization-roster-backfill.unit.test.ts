import { base64url } from 'jose';
import { expect, it, vi, type Mock } from 'vitest';

import { epochMillisecondsSchema } from '#sign-in-core/contracts/sign-in-platform';
import { recoverForgottenOrganization } from '#sign-in-core/organizations/organization-central-recovery';
import type {
	OrganizationFleetState,
	OrganizationProvisioningClient,
} from '#sign-in-core/organizations/organization-provisioning';
import {
	runOrganizationRosterBackfill,
	verifyOrganizationRosterCompleteness,
	type OrganizationRosterBackfillDependencies,
} from '#sign-in-core/organizations/organization-roster-backfill';
import type {
	OrganizationStampRecord,
	OrganizationStampRecords,
} from '#sign-in-core/organizations/organization-stamp-renewal';
import {
	organizationIdSchema,
	type OrganizationId,
} from '#sign-in-core/storage/models/sign-in-store';

const id = organizationIdSchema.parse('01900000-0000-7000-8000-000000000001');
const second = organizationIdSchema.parse('01900000-0000-7000-8000-000000000002');
const now = 2_000_000_000;
const stamp = { digest: 'a'.repeat(64), expiresAt: now + 10_368_000, signingKeyId: 'active' };
const current = { kind: 'current', ...stamp } as const;
const provisioned = { kind: 'provisioned' } as const;
const stale = { kind: 'refused', reason: 'stale' } as const;
const ready = { id, fleetState: 'ready' } as const;
const clock = { now: () => epochMillisecondsSchema.parse(now * 1000) };

function signed(replaces?: string): string {
	const header = base64url.encode(JSON.stringify({ kid: 'active' }));
	const claims = base64url.encode(
		JSON.stringify({
			purpose: 'fleet-organization-stamp',
			version: 1,
			iss: 'https://auth.example.invalid',
			aud: 'https://central.example.invalid',
			sub: id,
			organization_id: id,
			iat: now,
			exp: stamp.expiresAt,
			replaces,
		}),
	);
	return `${header}.${claims}.signature`;
}

function fixture(
	rows: readonly { id: OrganizationId; fleetState: OrganizationFleetState }[] = [ready],
): {
	readonly deps: OrganizationRosterBackfillDependencies;
	readonly read: Mock<OrganizationProvisioningClient['readStatementDigest']>;
	readonly send: Mock<OrganizationProvisioningClient['provisionOrganization']>;
	readonly sign: Mock<OrganizationRosterBackfillDependencies['sign']>;
	readonly cancel: Mock;
	readonly events: readonly string[];
	readonly record: () => OrganizationStampRecord;
	readonly expire: (sent?: string | null) => void;
} {
	const events: string[] = [];
	let record: OrganizationStampRecord = {
		fleetState: 'ready',
		confirmed: stamp,
		sent: null,
		renewedAt: null,
		unansweredTries: 0,
		refusedTries: 0,
		lastTry: null,
	};
	const stamps: OrganizationStampRecords = {
		readStampRecord: async () => ({ kind: 'available', value: record }),
		seedConfirmedStamp: async ({ stamp: confirmed }) => {
			events.push('seed');
			record = { ...record, confirmed };
			return { kind: 'available', value: true };
		},
		forgetConfirmedStamp: async () => {
			events.push('forget');
			record = { ...record, confirmed: null };
			return { kind: 'available', value: true };
		},
		claimSentStamp: async ({ statement }) => {
			events.push('claim');
			record = { ...record, sent: statement };
			return { kind: 'available', value: true };
		},
		confirmSentStamp: async ({ statement, stamp: confirmed }) => {
			events.push('confirm');
			if (record.sent !== statement) throw new Error('unclaimed');
			record = { ...record, confirmed, sent: null };
			return { kind: 'available', value: true };
		},
		recordUnsentTry: async () => ({ kind: 'available', value: true }),
		recordStampTry: async () => ({ kind: 'available', value: true }),
	};
	const read = vi
		.fn<OrganizationProvisioningClient['readStatementDigest']>()
		.mockResolvedValue(current);
	const send = vi
		.fn<OrganizationProvisioningClient['provisionOrganization']>()
		.mockImplementation(async () => {
			events.push('send');
			return provisioned;
		});
	const centralClient = { readStatementDigest: read, provisionOrganization: send };
	const cancel = vi.fn();
	const revisions = {
		forgetCentralAcknowledgements: async () => {
			events.push('forget-acks');
			return { kind: 'available', value: undefined } as const;
		},
	};
	const sign = vi
		.fn<OrganizationRosterBackfillDependencies['sign']>()
		.mockImplementation(async ({ replaces }) => signed(replaces));
	const deps: OrganizationRosterBackfillDependencies = {
		organizations: {
			allOrganizationIds: async () => ({ kind: 'available', value: rows }),
			readFleetState: async () => ({ kind: 'available', value: rows[0]?.fleetState ?? null }),
			markFleetReady: async () => {
				events.push('ready');
				return { kind: 'available', value: undefined };
			},
		},
		startDeadline: () => ({ signal: new AbortController().signal, cancel }),
		clock,
		crypto: globalThis.crypto,
		stamps,
		revisions,
		centralClient,
		sign,
		recover: (organizationId, deadline) =>
			recoverForgottenOrganization({
				organizationId,
				deadline,
				currentSigningKeyId: 'active',
				stamps,
				revisions,
				centralClient,
				clock,
				crypto: globalThis.crypto,
				sign,
			}),
	};
	return {
		deps,
		read,
		send,
		sign,
		cancel,
		events,
		record: () => record,
		expire: (sent: string | null = null): void => {
			record = { ...record, confirmed: { ...stamp, expiresAt: now - 1 }, sent };
		},
	};
}

it('rejects both roster operations when the organization inventory is unavailable', async () => {
	const { deps } = fixture();
	vi.spyOn(deps.organizations, 'allOrganizationIds').mockResolvedValue({
		kind: 'store-unavailable',
		reason: 'database-error',
	});
	const inventoryError = /^Organization inventory unavailable: database-error$/u;
	await expect(runOrganizationRosterBackfill(deps)).rejects.toThrow(inventoryError);
	await expect(
		verifyOrganizationRosterCompleteness({ ...deps, transport: { fetch: vi.fn() } }),
	).rejects.toThrow(inventoryError);
});

it('replays a current key on each run with no predecessor or stamp write', async () => {
	const f = fixture();
	const initial = f.record();
	const expected = {
		replayed: 1,
		renewed: 0,
		recoveredForgotten: 0,
		provisionedFromSettingUp: 0,
		failed: [],
	};
	expect(await runOrganizationRosterBackfill(f.deps)).toEqual(expected);
	expect(await runOrganizationRosterBackfill(f.deps)).toEqual(expected);
	expect(f.read).toHaveBeenCalledBefore(f.sign);
	expect(f.sign.mock.calls).toEqual([[{ organizationId: id }], [{ organizationId: id }]]);
	expect(f.events).toEqual(['send', 'send']);
	expect(f.record()).toBe(initial);
	expect(f.cancel).toHaveBeenCalledTimes(2);
});

it('re-probes a forgotten organization, forgets ACKs before provisioning and seeds only Central facts', async () => {
	const f = fixture();
	f.read
		.mockResolvedValueOnce({ kind: 'none' })
		.mockResolvedValueOnce({ kind: 'none' })
		.mockResolvedValueOnce({ ...current, digest: 'b'.repeat(64) });
	expect(await runOrganizationRosterBackfill(f.deps)).toMatchObject({
		recoveredForgotten: 1,
		failed: [],
	});
	expect(f.events).toEqual(['forget', 'forget-acks', 'send', 'seed']);
	expect(f.record().confirmed).toEqual({ ...stamp, digest: 'b'.repeat(64) });
	expect(f.sign.mock.calls).toEqual([[{ organizationId: id }]]);
});

it('keeps the recovery outcome if the second probe finds a stamp', async () => {
	const f = fixture();
	f.read.mockResolvedValueOnce({ kind: 'none' });
	expect((await runOrganizationRosterBackfill(f.deps)).failed).toEqual([
		{
			organizationId: id,
			fleetState: 'ready',
			reason: JSON.stringify({ kind: 'not-forgotten', probe: 'current' }),
		},
	]);
	expect(f.events).toEqual([]);
});

it('never sends blindly and continues after a failed digest', async () => {
	const f = fixture([ready, { id: second, fleetState: 'ready' }]);
	f.read.mockResolvedValueOnce({ kind: 'unavailable', reason: 'timeout' });
	expect(await runOrganizationRosterBackfill(f.deps)).toMatchObject({
		replayed: 1,
		failed: [{ organizationId: id, fleetState: 'ready', reason: 'timeout' }],
	});
	expect(f.send.mock.calls.map(([request]) => request.organizationId)).toEqual([second]);
	expect(f.cancel).toHaveBeenCalledTimes(2);
});

it('renews an expired stamp only through claim and confirmation after stale setup', async () => {
	const f = fixture();
	f.expire();
	f.read.mockResolvedValue({ ...current, expiresAt: now - 1 });
	f.send.mockResolvedValueOnce(stale);
	expect(await runOrganizationRosterBackfill(f.deps)).toMatchObject({ renewed: 1, failed: [] });
	expect(f.events).toEqual(['claim', 'send', 'confirm']);
	expect(f.sign.mock.calls).toEqual([
		[{ organizationId: id }],
		[{ organizationId: id, replaces: stamp.digest }],
	]);
	expect(f.record().sent).toBeNull();
	expect(f.record().confirmed?.expiresAt).toBe(stamp.expiresAt);
});

it('resends the exact pending replacement when stale setup enters renewal', async () => {
	const f = fixture();
	const pending = signed('c'.repeat(64));
	f.expire(pending);
	f.send.mockResolvedValueOnce(stale);
	expect((await runOrganizationRosterBackfill(f.deps)).renewed).toBe(1);
	expect(f.send.mock.calls[1]?.[0].organizationStatement).toBe(pending);
	expect(f.sign).toHaveBeenCalledTimes(1);
	expect(f.events).toEqual(['send', 'confirm']);
});

it.each([provisioned, stale])(
	'retries a current renewal exactly once with result $kind',
	async (answer) => {
		const f = fixture();
		f.send.mockResolvedValueOnce(stale).mockResolvedValueOnce(answer);
		const result = await runOrganizationRosterBackfill(f.deps);
		expect(result.replayed).toBe(answer.kind === 'provisioned' ? 1 : 0);
		expect(result.failed).toEqual(
			answer.kind === 'provisioned'
				? []
				: [{ organizationId: id, fleetState: 'ready', reason: 'stale' }],
		);
		expect(f.send).toHaveBeenCalledTimes(2);
	},
);

it('reports an unanswered renewal without claiming success', async () => {
	const f = fixture();
	f.expire();
	f.send.mockResolvedValueOnce(stale).mockResolvedValueOnce({ kind: 'unknown', reason: 'timeout' });
	const result = await runOrganizationRosterBackfill(f.deps);
	expect(result.failed).toEqual([
		{
			organizationId: id,
			fleetState: 'ready',
			reason: JSON.stringify({ kind: 'unanswered', reason: 'timeout' }),
		},
	]);
	expect(f.record().sent).toBe(signed(stamp.digest));
});

it.each([
	{ kind: 'refused', reason: 'invalid-statement' },
	{ kind: 'unknown', reason: 'malformed-reply' },
] as const)('reports setup $reason without renewal', async (answer) => {
	const f = fixture();
	f.send.mockResolvedValueOnce(answer);
	expect((await runOrganizationRosterBackfill(f.deps)).failed).toEqual([
		{ organizationId: id, fleetState: 'ready', reason: answer.reason },
	]);
	expect(f.send).toHaveBeenCalledTimes(1);
});

it('routes settingUp through the provisioning owner and seeds after marking ready', async () => {
	const f = fixture([{ id, fleetState: 'settingUp' }]);
	expect(await runOrganizationRosterBackfill(f.deps)).toMatchObject({
		provisionedFromSettingUp: 1,
		failed: [],
	});
	expect(f.events).toEqual(['send', 'ready', 'seed']);
	expect(f.send).toHaveBeenCalledBefore(f.read);
});

it.each(['ready', 'settingUp'] as const)(
	'isolates a signing failure for %s',
	async (fleetState) => {
		const f = fixture([
			{ id, fleetState },
			{ id: second, fleetState: 'ready' },
		]);
		f.sign.mockRejectedValueOnce(new Error('private'));
		expect(await runOrganizationRosterBackfill(f.deps)).toMatchObject({
			replayed: 1,
			failed: [{ organizationId: id, fleetState, reason: 'signing-unavailable' }],
		});
	},
);

it('audits both states, distinguishing missing, digest and roster failures', async () => {
	const ids = Array.from({ length: 7 }, (_, index) =>
		organizationIdSchema.parse(`01900000-0000-7000-8000-00000000000${index}`),
	);
	const f = fixture(
		ids.map((organizationId, index) => ({
			id: organizationId,
			fleetState: index === 0 ? 'settingUp' : 'ready',
		})),
	);
	f.read.mockImplementation(async (organizationId) => {
		if (organizationId === ids[1]) return { kind: 'none' };
		if (organizationId === ids[2]) return { kind: 'unavailable', reason: 'timeout' };
		return current;
	});
	const requests: unknown[] = [];
	const result = await verifyOrganizationRosterCompleteness({
		...f.deps,
		transport: {
			fetch: async (request) => {
				const body: unknown = await request.json();
				requests.push([
					new URL(request.url).pathname,
					request.method,
					request.headers.get('x-central-entry'),
					body,
				]);
				const organizationId = ids[[0, 3, 4, 5, 6][requests.length - 1] ?? 0];
				if (organizationId === ids[4]) return new Response(null, { status: 503 });
				if (organizationId === ids[5])
					return Response.json({
						result: 'organizationExists',
						organizationId,
						exists: true,
						extra: 1,
					});
				return Response.json({
					result: 'organizationExists',
					organizationId: organizationId === ids[6] ? id : organizationId,
					exists: organizationId !== ids[3],
				});
			},
		},
	});
	expect(requests).toEqual(
		[0, 3, 4, 5, 6].map((index) => [
			'/internal/organization-roster',
			'POST',
			'private-mcp-portal',
			{ operation: 'organizationExists', organizationId: ids[index] },
		]),
	);
	expect(result).toEqual({
		totalChecked: 7,
		centralStampedCount: 5,
		verifiedInRoster: 1,
		missingFromRoster: [ids[3]],
		digestErrors: [{ organizationId: ids[2], reason: 'timeout' }],
		rosterErrors: [
			{ organizationId: ids[4], reason: 'unavailable' },
			{ organizationId: ids[5], reason: 'malformed-reply' },
			{ organizationId: ids[6], reason: 'organization-mismatch' },
		],
	});
	expect(f.send).not.toHaveBeenCalled();
	expect(f.cancel).toHaveBeenCalledTimes(7);
});
