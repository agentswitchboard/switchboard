import { expect, it, vi, type Mock } from 'vitest';

import { fleetPermissionPolicyDigest as target } from '#sign-in-core/organizations/fleet-permission-policy-digest';
import type { OrganizationFleetCallReadiness } from '#sign-in-core/organizations/organization-fleet-call';
import {
	runOrganizationPolicyDigestAdvancement as advance,
	verifyOrganizationPolicyDigestCompleteness as audit,
	type OrganizationPolicyDigestAdvancementDependencies,
} from '#sign-in-core/organizations/organization-policy-digest-advancement';
import {
	organizationIdSchema,
	type OrganizationId,
} from '#sign-in-core/storage/models/sign-in-store';
import type { FleetOrganization } from '#sign-in-core/storage/organization-membership-store';
import type {
	OrganizationFencePolicyRow,
	OrganizationPolicyDigestStore,
} from '#sign-in-core/storage/organization-policy-digest-store';
import { availableStoreValue } from '#sign-in-core/storage/store-query-results';

const oldDigest = 'a'.repeat(64);
const unavailable = { kind: 'store-unavailable', reason: 'database-error' } as const;
const delivered: OrganizationFleetCallReadiness = {
	kind: 'ready',
	renewal: { kind: 'current' },
	revisions: { kind: 'delivered', acknowledged: 1, deferred: 0, discrepancies: 0 },
};
const forgotten: OrganizationFleetCallReadiness = {
	kind: 'unavailable',
	renewal: { kind: 'current' },
	revisions: {
		kind: 'central-answered-unavailable',
		acknowledged: 0,
		deferred: 1,
		discrepancies: 0,
	},
};

function org(number: number): OrganizationId {
	return organizationIdSchema.parse(`01900000-0000-7000-8000-${String(number).padStart(12, '0')}`);
}

function fence(
	number: number,
	fields: Partial<OrganizationFencePolicyRow> = {},
): OrganizationFencePolicyRow {
	return {
		organizationId: org(number),
		state: 'active',
		revision: 1,
		acknowledgedRevision: 1,
		permissionPolicyDigest: oldDigest,
		...fields,
	};
}

interface PolicyFixture {
	readonly deps: OrganizationPolicyDigestAdvancementDependencies;
	readonly fences: ReadonlyMap<OrganizationId, OrganizationFencePolicyRow>;
	readonly acknowledge: (id: OrganizationId) => void;
	readonly prepareOrganizationFleetCall: Mock<
		OrganizationPolicyDigestAdvancementDependencies['prepareOrganizationFleetCall']
	>;
	readonly readOrganizationFences: Mock<OrganizationPolicyDigestStore['readOrganizationFences']>;
	readonly advanceActiveOrganizationFences: Mock<
		OrganizationPolicyDigestStore['advanceActiveOrganizationFences']
	>;
	readonly allOrganizationIds: Mock<
		OrganizationPolicyDigestAdvancementDependencies['organizations']['allOrganizationIds']
	>;
}

function fixture(
	rows: readonly OrganizationFencePolicyRow[] = [fence(1)],
	ready: readonly number[] = [1],
	settingUp: readonly number[] = [],
): PolicyFixture {
	const inventory: FleetOrganization[] = [
		...ready.map((n): FleetOrganization => ({ id: org(n), fleetState: 'ready' })),
		...settingUp.map((n): FleetOrganization => ({ id: org(n), fleetState: 'settingUp' })),
	];
	const fences = new Map(rows.map((row) => [row.organizationId, row]));
	const allOrganizationIds = vi.fn<
		OrganizationPolicyDigestAdvancementDependencies['organizations']['allOrganizationIds']
	>(async () => availableStoreValue(inventory));
	const readOrganizationFences = vi.fn<OrganizationPolicyDigestStore['readOrganizationFences']>(
		async (options) =>
			availableStoreValue(
				[...fences.values()].filter(
					({ organizationId }) => options?.organizationIds?.includes(organizationId) ?? true,
				),
			),
	);
	const advanceActiveOrganizationFences = vi.fn<
		OrganizationPolicyDigestStore['advanceActiveOrganizationFences']
	>(async ({ organizationIds, targetPolicyDigest }) => {
		const changed: OrganizationId[] = [];
		for (const { id } of inventory) {
			if (organizationIds !== undefined && !organizationIds.includes(id)) continue;
			const row = fences.get(id);
			if (
				row?.state !== 'active' ||
				row.permissionPolicyDigest === targetPolicyDigest ||
				row.revision === Number.MAX_SAFE_INTEGER
			)
				continue;
			fences.set(id, {
				...row,
				revision: row.revision + 1,
				permissionPolicyDigest: targetPolicyDigest,
			});
			changed.push(id);
		}
		return availableStoreValue(changed.toSorted());
	});
	const acknowledge = (id: OrganizationId): void => {
		const row = fences.get(id);
		if (!row) throw new Error('Missing test fence');
		fences.set(id, { ...row, acknowledgedRevision: row.revision });
	};
	const prepareOrganizationFleetCall = vi.fn<
		OrganizationPolicyDigestAdvancementDependencies['prepareOrganizationFleetCall']
	>(async (id) => {
		acknowledge(id);
		return delivered;
	});
	const deps = {
		organizations: { allOrganizationIds },
		policyDigests: { readOrganizationFences, advanceActiveOrganizationFences },
		loadedPolicyDigest: target,
		prepareOrganizationFleetCall,
	};
	return {
		deps,
		fences,
		acknowledge,
		prepareOrganizationFleetCall,
		readOrganizationFences,
		advanceActiveOrganizationFences,
		allOrganizationIds,
	};
}

const clean = {
	targetPolicyDigest: target,
	advancedOrganizationIds: [],
	drainedOrganizationIds: [],
	settingUpOrganizationIds: [],
	missingFenceOrganizationIds: [],
	orphanActiveFenceOrganizationIds: [],
	stillPendingOrganizationIds: [],
	failed: [],
};

it('advances and drains once, then performs no more delivery or revision changes', async () => {
	const { deps, fences, prepareOrganizationFleetCall } = fixture();
	expect(await advance(deps)).toEqual({
		...clean,
		advancedOrganizationIds: [org(1)],
		drainedOrganizationIds: [org(1)],
	});
	expect(await advance(deps)).toEqual(clean);
	expect(deps.policyDigests.advanceActiveOrganizationFences).toHaveBeenCalledWith({
		targetPolicyDigest: target,
		organizationIds: undefined,
	});
	expect(fences.get(org(1))).toEqual(
		fence(1, { revision: 2, acknowledgedRevision: 2, permissionPolicyDigest: target }),
	);
	expect(prepareOrganizationFleetCall.mock.calls).toEqual([[org(1)]]);
});

it('retries a failed push without advancing the durable revision a second time', async () => {
	const { deps, fences, prepareOrganizationFleetCall } = fixture();
	prepareOrganizationFleetCall.mockRejectedValueOnce(new Error('unavailable'));
	expect(await advance(deps)).toEqual({
		...clean,
		advancedOrganizationIds: [org(1)],
		stillPendingOrganizationIds: [org(1)],
		failed: [{ organizationId: org(1), reason: 'unavailable' }],
	});
	expect(fences.get(org(1))).toMatchObject({ revision: 2, acknowledgedRevision: 1 });
	expect(await advance(deps)).toEqual({ ...clean, drainedOrganizationIds: [org(1)] });
	expect(fences.get(org(1))).toMatchObject({ revision: 2, acknowledgedRevision: 2 });
});

it('keeps setup, missing, orphan, exhausted and terminal fences distinct in both reports', async () => {
	const rows = [
		fence(9),
		fence(1, { state: 'stopped' }),
		fence(2, { state: 'deleted' }),
		fence(3),
		fence(6, { revision: Number.MAX_SAFE_INTEGER }),
		fence(7, { permissionPolicyDigest: target, acknowledgedRevision: 0 }),
		fence(8),
	];
	const { deps, fences, prepareOrganizationFleetCall, advanceActiveOrganizationFences } = fixture(
		rows,
		[7, 6, 4, 2, 1],
		[5, 3],
	);
	expect(await audit(deps)).toEqual({
		targetPolicyDigest: target,
		totalActiveOrganizations: 3,
		totalReadyOrganizations: 2,
		matchingAndAcknowledged: 0,
		missingFenceOrganizationIds: [org(4), org(5)],
		orphanActiveFenceOrganizationIds: [org(8), org(9)],
		settingUpOrganizationIds: [],
		mismatchedDigestOrganizationIds: [org(3), org(6)],
		unacknowledgedReadyOrganizationIds: [org(7)],
	});
	expect(advanceActiveOrganizationFences).not.toHaveBeenCalled();
	expect(prepareOrganizationFleetCall).not.toHaveBeenCalled();
	expect(await advance(deps)).toEqual({
		...clean,
		advancedOrganizationIds: [org(3)],
		drainedOrganizationIds: [org(7)],
		settingUpOrganizationIds: [org(3)],
		missingFenceOrganizationIds: [org(4), org(5)],
		orphanActiveFenceOrganizationIds: [org(8), org(9)],
		stillPendingOrganizationIds: [org(6)],
		failed: [{ organizationId: org(6), reason: 'digest-not-advanced' }],
	});
	expect(prepareOrganizationFleetCall.mock.calls).toEqual([[org(7)]]);
	expect(fences.get(org(3))).toMatchObject({
		revision: 2,
		acknowledgedRevision: 1,
		permissionPolicyDigest: target,
	});
	for (const row of rows)
		if (row.organizationId !== org(3) && row.organizationId !== org(7))
			expect(fences.get(row.organizationId)).toEqual(row);
	expect(await audit(deps)).toMatchObject({
		matchingAndAcknowledged: 1,
		settingUpOrganizationIds: [org(3)],
		mismatchedDigestOrganizationIds: [org(6)],
	});
});

it('scopes both inventory and orphan detection to the selected IDs', async () => {
	const { deps, fences } = fixture([fence(1), fence(2), fence(4), fence(5)], [3, 2, 1]);
	const selection = { organizationIds: [org(4), org(2)] };
	expect(await advance(deps, selection)).toEqual({
		...clean,
		advancedOrganizationIds: [org(2)],
		drainedOrganizationIds: [org(2)],
		orphanActiveFenceOrganizationIds: [org(4)],
	});
	expect(deps.policyDigests.advanceActiveOrganizationFences).toHaveBeenCalledWith({
		targetPolicyDigest: target,
		organizationIds: selection.organizationIds,
	});
	expect(await audit(deps, selection)).toMatchObject({
		totalActiveOrganizations: 1,
		matchingAndAcknowledged: 1,
		missingFenceOrganizationIds: [],
		orphanActiveFenceOrganizationIds: [org(4)],
	});
	expect(fences.get(org(1))).toEqual(fence(1));
	expect(await advance(deps, { organizationIds: [] })).toEqual(clean);
});

it('uses the retained ACK even when readiness reports delivery, a forgotten organization, or a failed renewal', async () => {
	const { deps, prepareOrganizationFleetCall } = fixture([fence(1), fence(2), fence(3)], [3, 2, 1]);
	prepareOrganizationFleetCall
		.mockResolvedValueOnce(delivered)
		.mockResolvedValueOnce(forgotten)
		.mockResolvedValueOnce({
			kind: 'unavailable',
			renewal: { kind: 'signing-unavailable' },
			revisions: { kind: 'not-attempted' },
		});
	expect(await advance(deps)).toMatchObject({
		drainedOrganizationIds: [],
		stillPendingOrganizationIds: [org(1), org(2), org(3)],
		failed: [
			{ organizationId: org(1), reason: 'revisions:delivered' },
			{ organizationId: org(2), reason: 'central-answered-unavailable' },
			{ organizationId: org(3), reason: 'renewal:signing-unavailable' },
		],
	});
	expect(prepareOrganizationFleetCall.mock.calls).toEqual([[org(1)], [org(2)], [org(3)]]);
});

it('counts an acknowledged fence even when a person pair defers', async () => {
	const { deps, acknowledge, prepareOrganizationFleetCall } = fixture();
	prepareOrganizationFleetCall.mockImplementationOnce(async (id) => {
		acknowledge(id);
		return {
			kind: 'unavailable',
			renewal: { kind: 'current' },
			revisions: { kind: 'pending', acknowledged: 1, deferred: 1, discrepancies: 0 },
		};
	});
	expect(await advance(deps)).toEqual({
		...clean,
		advancedOrganizationIds: [org(1)],
		drainedOrganizationIds: [org(1)],
	});
	expect(await advance(deps)).toEqual(clean);
});

it('isolates an unavailable post-drain read and still drains the next organization', async () => {
	const { deps, readOrganizationFences, prepareOrganizationFleetCall } = fixture(
		[fence(1), fence(2)],
		[2, 1],
	);
	prepareOrganizationFleetCall.mockImplementationOnce(async () => {
		readOrganizationFences.mockResolvedValueOnce(unavailable);
		return delivered;
	});
	expect(await advance(deps)).toMatchObject({
		drainedOrganizationIds: [org(2)],
		stillPendingOrganizationIds: [org(1)],
		failed: [{ organizationId: org(1), reason: 'store-unavailable' }],
	});
	expect(readOrganizationFences.mock.calls.slice(1)).toEqual([
		[{ organizationIds: [org(1)] }],
		[{ organizationIds: [org(2)] }],
	]);
});

it.each(['b'.repeat(63), 'b'.repeat(128), 'B'.repeat(64), ''])(
	'refuses invalid wire digest %# before inventory or writes',
	async (loadedPolicyDigest) => {
		const { deps, allOrganizationIds, advanceActiveOrganizationFences } = fixture();
		await expect(advance({ ...deps, loadedPolicyDigest })).rejects.toThrow(RangeError);
		await expect(audit({ ...deps, loadedPolicyDigest })).rejects.toThrow(RangeError);
		expect(allOrganizationIds).not.toHaveBeenCalled();
		expect(advanceActiveOrganizationFences).not.toHaveBeenCalled();
	},
);

it('fails closed on an unavailable inventory, update or initial read', async () => {
	const { deps, allOrganizationIds, advanceActiveOrganizationFences, readOrganizationFences } =
		fixture();
	allOrganizationIds.mockResolvedValueOnce(unavailable);
	await expect(advance(deps)).rejects.toThrow('inventory unavailable');
	expect(advanceActiveOrganizationFences).not.toHaveBeenCalled();
	advanceActiveOrganizationFences.mockResolvedValueOnce(unavailable);
	await expect(advance(deps)).rejects.toThrow('update unavailable');
	readOrganizationFences.mockResolvedValue(unavailable);
	await expect(advance(deps)).rejects.toThrow('fences unavailable');
	await expect(audit(deps)).rejects.toThrow('fences unavailable');
});
