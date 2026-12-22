import { organizationRevisionPushSchema } from '#sign-in-core/central-link/authorization-revision-push-client';
import type { SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import { fleetPermissionPolicyDigest } from '#sign-in-core/organizations/fleet-permission-policy-digest';
import type { OrganizationFleetCallReadiness } from '#sign-in-core/organizations/organization-fleet-call';
import type { OrganizationFleetState } from '#sign-in-core/organizations/organization-provisioning';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import type { OrganizationId, SignInStore } from '#sign-in-core/storage/models/sign-in-store';
import type { OrganizationMembershipRecords } from '#sign-in-core/storage/organization-membership-store';
import {
	createOrganizationPolicyDigestStore,
	type OrganizationPolicyDigestStore,
} from '#sign-in-core/storage/organization-policy-digest-store';

export interface OrganizationPolicyDigestError {
	readonly organizationId: OrganizationId;
	readonly reason: string;
}

export interface OrganizationPolicyDigestAdvancement {
	readonly targetPolicyDigest: string;
	readonly advancedOrganizationIds: readonly OrganizationId[];
	readonly drainedOrganizationIds: readonly OrganizationId[];
	readonly settingUpOrganizationIds: readonly OrganizationId[];
	readonly missingFenceOrganizationIds: readonly OrganizationId[];
	readonly orphanActiveFenceOrganizationIds: readonly OrganizationId[];
	readonly stillPendingOrganizationIds: readonly OrganizationId[];
	readonly failed: readonly OrganizationPolicyDigestError[];
}

export interface OrganizationPolicyDigestCompleteness {
	readonly targetPolicyDigest: string;
	readonly totalActiveOrganizations: number;
	readonly totalReadyOrganizations: number;
	readonly matchingAndAcknowledged: number;
	readonly settingUpOrganizationIds: readonly OrganizationId[];
	readonly missingFenceOrganizationIds: readonly OrganizationId[];
	readonly orphanActiveFenceOrganizationIds: readonly OrganizationId[];
	readonly mismatchedDigestOrganizationIds: readonly OrganizationId[];
	readonly unacknowledgedReadyOrganizationIds: readonly OrganizationId[];
}

export interface OrganizationPolicyDigestAdvancementDependencies {
	readonly organizations: Pick<OrganizationMembershipRecords, 'allOrganizationIds'>;
	readonly policyDigests: OrganizationPolicyDigestStore;
	readonly loadedPolicyDigest: string;
	readonly prepareOrganizationFleetCall: (
		organizationId: OrganizationId,
	) => Promise<OrganizationFleetCallReadiness>;
}

export interface OrganizationPolicyDigestAuditDependencies {
	readonly organizations: Pick<OrganizationMembershipRecords, 'allOrganizationIds'>;
	readonly policyDigests: Pick<OrganizationPolicyDigestStore, 'readOrganizationFences'>;
	readonly loadedPolicyDigest: string;
}

export function createOrganizationPolicyDigestOperations(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly platform: Pick<SignInPlatform, 'clock' | 'runAtomically'>;
	readonly store: Pick<SignInStore, 'organizations'>;
	readonly native: () => {
		readonly prepareOrganizationFleetCall: (request: {
			readonly body: { readonly organizationId: OrganizationId };
		}) => Promise<OrganizationFleetCallReadiness>;
	};
}): {
	readonly advanceOrganizationPolicyDigest: () => Promise<OrganizationPolicyDigestAdvancement>;
	readonly verifyOrganizationPolicyDigestCompleteness: () => Promise<OrganizationPolicyDigestCompleteness>;
} {
	const inventory = {
		organizations: props.store.organizations,
		policyDigests: createOrganizationPolicyDigestStore(props),
		loadedPolicyDigest: fleetPermissionPolicyDigest,
	};
	return {
		advanceOrganizationPolicyDigest: () =>
			runOrganizationPolicyDigestAdvancement({
				...inventory,
				prepareOrganizationFleetCall: (organizationId) =>
					props.native().prepareOrganizationFleetCall({ body: { organizationId } }),
			}),
		verifyOrganizationPolicyDigestCompleteness: () =>
			verifyOrganizationPolicyDigestCompleteness(inventory),
	};
}

interface OrganizationSelection {
	readonly organizationIds?: readonly OrganizationId[];
}

interface PolicyInventory {
	readonly ids: readonly OrganizationId[];
	readonly fleetStates: ReadonlyMap<OrganizationId, OrganizationFleetState>;
}

async function readPolicyInventory(
	deps: OrganizationPolicyDigestAuditDependencies,
	options?: OrganizationSelection,
): Promise<PolicyInventory> {
	if (
		!organizationRevisionPushSchema.shape.permissionPolicyDigest.safeParse(deps.loadedPolicyDigest)
			.success
	)
		throw new RangeError('Invalid organization permission policy digest');
	const rows = await deps.organizations.allOrganizationIds();
	if (rows.kind === 'store-unavailable')
		throw new Error(`Organization inventory unavailable: ${rows.reason}`);
	const selected =
		options?.organizationIds === undefined ? undefined : new Set(options.organizationIds);
	const fleetStates = new Map<OrganizationId, OrganizationFleetState>();
	for (const { id, fleetState } of rows.value) {
		if (selected === undefined || selected.has(id)) fleetStates.set(id, fleetState);
	}
	return { ids: [...fleetStates.keys()].toSorted(), fleetStates };
}

async function classifyOrganizationFences(
	deps: OrganizationPolicyDigestAuditDependencies,
	inventory: PolicyInventory,
	options?: OrganizationSelection,
): Promise<OrganizationPolicyDigestCompleteness> {
	const fences = await deps.policyDigests.readOrganizationFences(options);
	if (fences.kind === 'store-unavailable')
		throw new Error(`Organization fences unavailable: ${fences.reason}`);
	const byId = new Map(fences.value.map((row) => [row.organizationId, row]));
	// A concurrent creation after the inventory read may appear here until the next run.
	const orphanActiveFenceOrganizationIds = fences.value
		.filter((row) => row.state === 'active' && !inventory.fleetStates.has(row.organizationId))
		.map((row) => row.organizationId)
		.toSorted();
	const missingFenceOrganizationIds: OrganizationId[] = [];
	const mismatchedDigestOrganizationIds: OrganizationId[] = [];
	const settingUpOrganizationIds: OrganizationId[] = [];
	const unacknowledgedReadyOrganizationIds: OrganizationId[] = [];
	let totalActiveOrganizations = 0;
	let totalReadyOrganizations = 0;
	let matchingAndAcknowledged = 0;
	for (const id of inventory.ids) {
		const fence = byId.get(id);
		if (fence === undefined) {
			missingFenceOrganizationIds.push(id);
			continue;
		}
		if (fence.state !== 'active') continue;
		totalActiveOrganizations += 1;
		const ready = inventory.fleetStates.get(id) === 'ready';
		if (ready) totalReadyOrganizations += 1;
		if (fence.permissionPolicyDigest !== deps.loadedPolicyDigest)
			mismatchedDigestOrganizationIds.push(id);
		else if (!ready) settingUpOrganizationIds.push(id);
		else if (fence.revision > fence.acknowledgedRevision)
			unacknowledgedReadyOrganizationIds.push(id);
		else matchingAndAcknowledged += 1;
	}
	return {
		targetPolicyDigest: deps.loadedPolicyDigest,
		totalActiveOrganizations,
		totalReadyOrganizations,
		matchingAndAcknowledged,
		settingUpOrganizationIds,
		missingFenceOrganizationIds,
		orphanActiveFenceOrganizationIds,
		mismatchedDigestOrganizationIds,
		unacknowledgedReadyOrganizationIds,
	};
}

export async function verifyOrganizationPolicyDigestCompleteness(
	deps: OrganizationPolicyDigestAuditDependencies,
	options?: OrganizationSelection,
): Promise<OrganizationPolicyDigestCompleteness> {
	const inventory = await readPolicyInventory(deps, options);
	return classifyOrganizationFences(deps, inventory, options);
}

async function drainOrganizationFence(
	deps: OrganizationPolicyDigestAdvancementDependencies,
	organizationId: OrganizationId,
): Promise<{ readonly kind: 'drained' } | { readonly kind: 'pending'; readonly reason: string }> {
	let readiness: OrganizationFleetCallReadiness | undefined;
	try {
		readiness = await deps.prepareOrganizationFleetCall(organizationId);
	} catch {
		// The organization ACK may already be durable when a later person delivery fails.
	}
	const result = await deps.policyDigests.readOrganizationFences({
		organizationIds: [organizationId],
	});
	if (result.kind === 'store-unavailable') return { kind: 'pending', reason: result.kind };
	const fence = result.value[0];
	if (
		fence?.state === 'active' &&
		fence.permissionPolicyDigest === deps.loadedPolicyDigest &&
		fence.acknowledgedRevision >= fence.revision
	)
		return { kind: 'drained' };
	if (readiness === undefined) return { kind: 'pending', reason: 'unavailable' };
	const { revisions, renewal } = readiness;
	if (revisions.kind === 'central-answered-unavailable')
		return { kind: 'pending', reason: revisions.kind };
	return {
		kind: 'pending',
		reason:
			revisions.kind === 'not-attempted'
				? `renewal:${renewal.kind}`
				: `revisions:${revisions.kind}`,
	};
}

export async function runOrganizationPolicyDigestAdvancement(
	deps: OrganizationPolicyDigestAdvancementDependencies,
	options?: OrganizationSelection,
): Promise<OrganizationPolicyDigestAdvancement> {
	const inventory = await readPolicyInventory(deps, options);
	const advanced = await deps.policyDigests.advanceActiveOrganizationFences({
		targetPolicyDigest: deps.loadedPolicyDigest,
		organizationIds: options?.organizationIds,
	});
	if (advanced.kind === 'store-unavailable')
		throw new Error(`Organization policy update unavailable: ${advanced.reason}`);
	const report = await classifyOrganizationFences(deps, inventory, options);
	const failures = new Map<OrganizationId, string>();
	for (const id of report.mismatchedDigestOrganizationIds) failures.set(id, 'digest-not-advanced');
	const drainedOrganizationIds: OrganizationId[] = [];
	let pending = Promise.resolve();
	for (const id of report.unacknowledgedReadyOrganizationIds) {
		pending = pending.then(async () => {
			const outcome = await drainOrganizationFence(deps, id);
			if (outcome.kind === 'drained') drainedOrganizationIds.push(id);
			else failures.set(id, outcome.reason);
		});
	}
	await pending;
	const failed = inventory.ids.flatMap((organizationId) => {
		const reason = failures.get(organizationId);
		return reason === undefined ? [] : [{ organizationId, reason }];
	});
	return {
		targetPolicyDigest: deps.loadedPolicyDigest,
		advancedOrganizationIds: advanced.value,
		drainedOrganizationIds,
		settingUpOrganizationIds: report.settingUpOrganizationIds,
		missingFenceOrganizationIds: report.missingFenceOrganizationIds,
		orphanActiveFenceOrganizationIds: report.orphanActiveFenceOrganizationIds,
		stillPendingOrganizationIds: failed.map(({ organizationId }) => organizationId),
		failed,
	};
}
