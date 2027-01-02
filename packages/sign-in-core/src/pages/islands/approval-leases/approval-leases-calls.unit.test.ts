import { expect, it } from 'vitest';

import { approvalLeaseCalls } from '#sign-in-core/person-link/approval-leases/approval-leases-wire';

import {
	createStandInApprovalLeases,
	orderedLeaseRows,
} from '../../../../../sign-in-test-support/src/test-fixtures/stand-in-approval-leases';
import { standInCentral, organizationId } from '../live-approvals-test-harness';
import { createOrganizationAdminLink } from '../organization-admin-calls';
import {
	formatLeaseRemaining,
	loadApprovalLeases,
	readPreferredLeaseDuration,
	savePreferredLeaseDuration,
	submitGrantApprovalLease,
	submitRevokeApprovalLease,
	grantLeaseOutcomeWords,
	revokeLeaseOutcomeWords,
	mapWireApprovalLeaseToRecord,
} from './approval-leases-calls';

const now = '2026-11-23T12:00:00Z';

it('rounds up remaining minutes and stops counting at the deadline', () => {
	const deadlineMs = Date.parse(now);
	expect(formatLeaseRemaining(now, deadlineMs - 57 * 60_000 - 1)).toBe('58m left');
	expect(formatLeaseRemaining(now, deadlineMs - 1)).toBe('1m left');
	expect(formatLeaseRemaining(now, deadlineMs)).toBe('Deadline passed');
	expect(formatLeaseRemaining(now, deadlineMs + 1)).toBe('Deadline passed');
});

it('sends lease operations with stable receipts and reports ended history', async () => {
	const { ports } = standInCentral({ views: [], leaseReply: createStandInApprovalLeases(now) });
	const link = createOrganizationAdminLink({ organizationId, ports });
	try {
		const target = { kind: 'workspaceRoot', workspaceId: organizationId } as const;
		const grant = { link, target, durationPreset: '8h', operationId: ports.nextId() } as const;
		const result = await submitGrantApprovalLease(grant);
		if (result.kind !== 'granted') throw new Error(result.kind);
		expect(grantLeaseOutcomeWords(result)).toBe('Timed pass granted.');
		const { approvalGrantLeaseId } = result.lease;
		expect(
			mapWireApprovalLeaseToRecord(
				result.lease,
				new Map([[organizationId, 'Research']]),
				Date.parse(now) + 60000,
			),
		).toMatchObject({ workspaceName: 'Research', remaining: '7h left' });
		expect(await submitGrantApprovalLease({ ...grant, durationPreset: '1h' })).toEqual({
			kind: 'operationConflict',
		});
		expect(await submitGrantApprovalLease({ ...grant, operationId: ports.nextId() })).toEqual({
			kind: 'activeLeaseExists',
			existingLeaseId: approvalGrantLeaseId,
		});
		expect(
			await loadApprovalLeases({ link, workspaceId: organizationId, includeEnded: false }),
		).toEqual({ kind: 'loaded', leases: [result.lease], hasMore: false });
		const revoke = { link, approvalGrantLeaseId, operationId: ports.nextId() };
		const ended = await submitRevokeApprovalLease(revoke);
		if (ended.kind !== 'revoked') throw new Error(ended.kind);
		expect(revokeLeaseOutcomeWords(ended)).toBe('Timed pass revoked.');
		expect(await submitRevokeApprovalLease(revoke)).toEqual(ended);
		expect(await submitGrantApprovalLease(grant)).toEqual(result);
		expect(revokeLeaseOutcomeWords({ kind: 'alreadyEnded', lease: ended.lease })).toBe(
			'This pass has already ended.',
		);
		expect(await loadApprovalLeases({ link, includeEnded: false })).toMatchObject({ leases: [] });
		expect(await loadApprovalLeases({ link, includeEnded: true })).toMatchObject({
			leases: [{ approvalGrantLeaseId, state: 'revoked', endedReason: 'revokedByPerson' }],
		});
	} finally {
		link.close();
	}
});
it('does not turn a refused listing into an empty one', async () => {
	const { ports } = standInCentral({ views: [] });
	const link = createOrganizationAdminLink({ organizationId, ports });
	try {
		expect(await loadApprovalLeases({ link, includeEnded: true })).toEqual({
			kind: 'not-permitted',
		});
	} finally {
		link.close();
	}
});
it('reports a truncated batch and sends the cursor Central returned', async () => {
	const { ports, calls } = standInCentral({
		views: [],
		leaseReply: (_call, body) => ({
			kind: 'page',
			items: [],
			next: approvalLeaseCalls.listApprovalLeases.body.parse(body).includeEnded
				? organizationId
				: null,
		}),
	});
	const link = createOrganizationAdminLink({ organizationId, ports });
	try {
		expect(await loadApprovalLeases({ link, includeEnded: true })).toEqual({
			kind: 'loaded',
			leases: [],
			hasMore: true,
		});
		expect(calls.map((row) => row.body)).toEqual([
			{ includeEnded: false, limit: 50 },
			{ includeEnded: true, limit: 50 },
			{ includeEnded: true, limit: 50, cursor: organizationId },
		]);
	} finally {
		link.close();
	}
});
it('distinguishes refusal, conflict, eligibility and uncertain writes', () => {
	for (const [kind, words] of [
		['notPermitted', 'permission'],
		['not-permitted', 'permission'],
		['unavailable', 'could not be confirmed'],
		['operationConflict', 'conflicts'],
	] as const) {
		expect(grantLeaseOutcomeWords({ kind })).toContain(words);
		expect(revokeLeaseOutcomeWords({ kind })).toContain(words);
	}
	expect(
		grantLeaseOutcomeWords({ kind: 'activeLeaseExists', existingLeaseId: organizationId }),
	).toContain('already exists');
	expect(grantLeaseOutcomeWords({ kind: 'targetNotEligible' })).toContain('not eligible');
	expect(revokeLeaseOutcomeWords({ kind: 'notVisible' })).toContain('no longer visible');
});
it.each(['1h', '8h', '24h'] as const)('remembers only the selected %s preset', (preset) => {
	const data = new Map<string, string>();
	const storage = {
		getItem: (key: string): string | null => data.get(key) ?? null,
		setItem: (key: string, value: string): void => {
			data.set(key, value);
		},
	};
	savePreferredLeaseDuration(storage, preset);
	expect([...data]).toEqual([['sb:approval-lease-duration-preset:v1', preset]]);
	expect(readPreferredLeaseDuration(storage)).toBe(preset);
});
it('defaults safely when storage is invalid, absent or blocked', () => {
	expect(readPreferredLeaseDuration(null)).toBe('1h');
	expect(readPreferredLeaseDuration({ getItem: () => '2h' })).toBe('1h');
	expect(
		readPreferredLeaseDuration({
			getItem: () => {
				throw new Error('blocked');
			},
		}),
	).toBe('1h');
	expect(() =>
		savePreferredLeaseDuration(
			{
				setItem: () => {
					throw new Error('blocked');
				},
			},
			'24h',
		),
	).not.toThrow();
});

it.each([250, 251])(
	'loads a newer active pass after %i ended passes with bounded history',
	async (endedCount) => {
		const rows = orderedLeaseRows(endedCount, 1);
		const central = standInCentral({
			views: [],
			leaseReply: createStandInApprovalLeases(now, rows),
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		try {
			const result = await loadApprovalLeases({ link, includeEnded: true });
			if (result.kind !== 'loaded') throw new Error(result.kind);
			expect(result.leases.filter((row) => row.state === 'active')).toEqual(rows.slice(endedCount));
			expect(result.leases.filter((row) => row.state === 'revoked')).toEqual(rows.slice(0, 250));
			expect(result.hasMore).toBe(true);
			expect(central.calls.map((row) => row.body['includeEnded'])).toEqual([
				false,
				true,
				true,
				true,
				true,
				true,
			]);
		} finally {
			link.close();
		}
	},
);
it('reads the sixth active page to completion even without history', async () => {
	const rows = orderedLeaseRows(0, 251);
	const central = standInCentral({ views: [], leaseReply: createStandInApprovalLeases(now, rows) });
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	try {
		const result = await loadApprovalLeases({ link, includeEnded: false });
		if (result.kind !== 'loaded') throw new Error(result.kind);
		expect(result.leases).toHaveLength(251);
		expect(result.leases).toEqual(rows);
		expect(result.hasMore).toBe(false);
		expect(central.calls.at(-1)?.body).toEqual({
			includeEnded: false,
			limit: 50,
			cursor: rows[249]?.approvalGrantLeaseId,
		});
	} finally {
		link.close();
	}
});

it('never describes a cyclic active listing as complete', async () => {
	const central = standInCentral({
		views: [],
		leaseReply: () => ({ kind: 'page', items: [], next: organizationId }),
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	try {
		expect(await loadApprovalLeases({ link, includeEnded: true })).toEqual({ kind: 'unavailable' });
		expect(central.calls.map((row) => row.body)).toEqual([
			{ includeEnded: false, limit: 50 },
			{ includeEnded: false, limit: 50, cursor: organizationId },
		]);
	} finally {
		link.close();
	}
});

it('preserves active and arming rows when history overlaps them', async () => {
	const [active, arming] = orderedLeaseRows(0, 2);
	if (!active || !arming) throw new Error('Missing lease fixtures');
	const pending = { ...arming, state: 'pendingActivation', armedRunCount: 0 } as const;
	const central = standInCentral({
		views: [],
		leaseReply: (_call, body) => {
			const { includeEnded } = approvalLeaseCalls.listApprovalLeases.body.parse(body);
			return {
				kind: 'page',
				items: includeEnded
					? [{ ...active, state: 'revoked', endedAt: now, endedReason: 'revokedByPerson' }, arming]
					: [active, pending],
				next: null,
			};
		},
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	try {
		expect(await loadApprovalLeases({ link, includeEnded: true })).toEqual({
			kind: 'loaded',
			leases: [active, pending],
			hasMore: false,
		});
	} finally {
		link.close();
	}
});
