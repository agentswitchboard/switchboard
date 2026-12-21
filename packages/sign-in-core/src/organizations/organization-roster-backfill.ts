import { decodeProtectedHeader } from 'jose';
import { z } from 'zod';

import type { CentralTransport } from '#sign-in-core/central-link/central-transport';
import { centralStatementDigestRequestSchema } from '#sign-in-core/central-link/organization-provisioning-client';
import type { OrganizationStatementSigningRequest } from '#sign-in-core/contracts/organization-statement';
import type {
	SignInDeadline,
	SignInDeadlines,
	SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import type { ForgottenOrganizationRecovery } from '#sign-in-core/organizations/organization-central-recovery';
import {
	ensureOrganizationProvisioned,
	type OrganizationProvisioningClient,
	type OrganizationStatementDigestAnswer,
	type ProvisionOrganizationAnswer,
} from '#sign-in-core/organizations/organization-provisioning';
import {
	renewOrganizationStampForUse,
	type OrganizationStampRenewalProps,
} from '#sign-in-core/organizations/organization-stamp-renewal';
import { withinDeadline } from '#sign-in-core/organizations/within-deadline';
import type { OrganizationId, SignInStore } from '#sign-in-core/storage/models/sign-in-store';
import type {
	FleetOrganization,
	OrganizationMembershipRecords,
} from '#sign-in-core/storage/organization-membership-store';

interface Inventory {
	readonly organizations: Pick<OrganizationMembershipRecords, 'allOrganizationIds'>;
	readonly startDeadline: () => SignInDeadline;
	readonly centralClient: Pick<OrganizationProvisioningClient, 'readStatementDigest'>;
}

interface NativeOrganizationOperations {
	readonly signOrganizationStatement: (request: {
		body: OrganizationStatementSigningRequest;
	}) => Promise<{ statement: string }>;
	readonly recoverForgottenOrganization: (request: {
		body: { organizationId: OrganizationId };
	}) => Promise<ForgottenOrganizationRecovery>;
}

/** Both operators use the host's private Central link and the provider's server-only signing context. */
export function createOrganizationRosterOperations(props: {
	readonly platform: SignInPlatform;
	readonly store: Pick<SignInStore, 'organizations' | 'organizationStamps' | 'revisionDelivery'>;
	readonly configuration: { readonly organizationStampRenewalDeadlineMilliseconds: number };
	readonly transport: CentralTransport;
	readonly native: (deadlines: SignInDeadlines) => NativeOrganizationOperations;
}): {
	readonly backfillOrganizationRoster: () => Promise<OrganizationRosterBackfill>;
	readonly verifyOrganizationRosterCompleteness: () => Promise<OrganizationRosterCompleteness>;
} {
	const { store, platform } = props;
	const inventory = {
		organizations: store.organizations,
		centralClient: platform.centralClient,
		startDeadline: () =>
			platform.deadlines.start(props.configuration.organizationStampRenewalDeadlineMilliseconds),
	};
	return {
		backfillOrganizationRoster: () =>
			runOrganizationRosterBackfill({
				...inventory,
				clock: platform.clock,
				crypto: platform.crypto,
				stamps: store.organizationStamps,
				revisions: store.revisionDelivery,
				sign: async (body) =>
					(await props.native(platform.deadlines).signOrganizationStatement({ body })).statement,
				recover: (organizationId, signal) =>
					props
						.native({ start: () => ({ signal, cancel: () => undefined }) })
						.recoverForgottenOrganization({ body: { organizationId } }),
			}),
		verifyOrganizationRosterCompleteness: () =>
			verifyOrganizationRosterCompleteness({ ...inventory, transport: props.transport }),
	};
}

export interface OrganizationRosterBackfillDependencies extends Omit<
	OrganizationStampRenewalProps,
	'organizationId' | 'deadline' | 'currentSigningKeyId'
> {
	readonly organizations: Pick<
		OrganizationMembershipRecords,
		'allOrganizationIds' | 'readFleetState' | 'markFleetReady'
	>;
	readonly startDeadline: () => SignInDeadline;
	/** Native server-only recovery resolves its own signing key inside this same deadline. */
	readonly recover: (
		organizationId: OrganizationId,
		deadline: AbortSignal,
	) => Promise<ForgottenOrganizationRecovery>;
}

export interface OrganizationRosterAuditDependencies extends Inventory {
	readonly transport: CentralTransport;
}

interface OrganizationError {
	readonly organizationId: OrganizationId;
	readonly reason: string;
}
type BackfillFailure = OrganizationError & Pick<FleetOrganization, 'fleetState'>;
export interface OrganizationRosterBackfill {
	readonly replayed: number;
	readonly recoveredForgotten: number;
	readonly renewed: number;
	readonly provisionedFromSettingUp: number;
	readonly failed: readonly BackfillFailure[];
}
export interface OrganizationRosterCompleteness {
	readonly totalChecked: number;
	readonly centralStampedCount: number;
	readonly verifiedInRoster: number;
	readonly missingFromRoster: readonly OrganizationId[];
	readonly digestErrors: readonly OrganizationError[];
	readonly rosterErrors: readonly OrganizationError[];
}

// A failed or invalid inventory must never produce an apparently clean zero-row audit.
async function visitOrganizations(
	deps: Inventory,
	visit: (row: FleetOrganization, signal: AbortSignal) => Promise<void>,
): Promise<number> {
	const rows = await deps.organizations.allOrganizationIds();
	if (rows.kind === 'store-unavailable')
		throw new Error(`Organization inventory unavailable: ${rows.reason}`);
	let pending = Promise.resolve();
	for (const row of rows.value) {
		pending = pending.then(async () => {
			const deadline = deps.startDeadline();
			try {
				await visit(row, deadline.signal);
			} finally {
				deadline.cancel();
			}
		});
	}
	await pending;
	return rows.value.length;
}

async function readDigest(
	deps: Inventory,
	organizationId: OrganizationId,
	signal: AbortSignal,
): Promise<OrganizationStatementDigestAnswer> {
	try {
		return await withinDeadline<OrganizationStatementDigestAnswer>(
			signal,
			() => deps.centralClient.readStatementDigest(organizationId, { signal }),
			{ kind: 'unavailable', reason: 'timeout' },
		);
	} catch {
		return { kind: 'unavailable', reason: 'unavailable' };
	}
}

type BackfillOutcome =
	| { readonly kind: Exclude<keyof OrganizationRosterBackfill, 'failed'> }
	| { readonly kind: 'failed'; readonly reason: string };

async function replaySetup(
	deps: OrganizationRosterBackfillDependencies,
	organizationId: OrganizationId,
	signal: AbortSignal,
): Promise<
	| { readonly kind: 'stale'; readonly statement: string }
	| { readonly kind: 'replayed' }
	| { readonly kind: 'failed'; readonly reason: string }
> {
	let statement: string;
	try {
		statement = await deps.sign({ organizationId });
	} catch {
		return { kind: 'failed', reason: 'signing-unavailable' };
	}
	const answer = await withinDeadline<ProvisionOrganizationAnswer>(
		signal,
		() =>
			deps.centralClient.provisionOrganization({
				organizationId,
				organizationStatement: statement,
				signal,
			}),
		{ kind: 'unknown', reason: 'timeout' },
	);
	if (answer.kind === 'provisioned') return { kind: 'replayed' };
	if (answer.kind === 'refused' && answer.reason === 'stale') return { kind: 'stale', statement };
	return { kind: 'failed', reason: answer.reason };
}

async function backfillOne(
	deps: OrganizationRosterBackfillDependencies,
	row: FleetOrganization,
	deadline: AbortSignal,
): Promise<BackfillOutcome> {
	const { id: organizationId } = row;
	if (row.fleetState === 'settingUp') {
		const setup = await ensureOrganizationProvisioned({
			organizationId,
			store: deps.organizations,
			stamps: deps.stamps,
			signStatement: deps.sign,
			centralClient: {
				readStatementDigest: (id) => readDigest(deps, id, deadline),
				provisionOrganization: (request) =>
					withinDeadline<ProvisionOrganizationAnswer>(
						deadline,
						() => deps.centralClient.provisionOrganization({ ...request, signal: deadline }),
						{ kind: 'unknown', reason: 'timeout' },
					),
			},
		});
		if (setup.kind === 'ready') return { kind: 'provisionedFromSettingUp' };
		return { kind: 'failed', reason: 'reason' in setup ? setup.reason : setup.kind };
	}
	const digest = await readDigest(deps, organizationId, deadline);
	if (digest.kind === 'unavailable') return { kind: 'failed', reason: digest.reason };
	if (digest.kind === 'none') {
		const recovery = await deps.recover(organizationId, deadline);
		return recovery.kind === 'recovered'
			? { kind: 'recoveredForgotten' }
			: { kind: 'failed', reason: JSON.stringify(recovery) };
	}
	const replay = await replaySetup(deps, organizationId, deadline);
	if (replay.kind !== 'stale') return replay;

	// Only the provider knows the active key. Its freshly signed setup tells us which key it used.
	const currentSigningKeyId = z.string().min(1).parse(decodeProtectedHeader(replay.statement).kid);
	const { renewal } = await renewOrganizationStampForUse({
		...deps,
		organizationId,
		currentSigningKeyId,
		deadline,
	});
	if (renewal.kind === 'renewed' || renewal.kind === 'reprovisioned') return { kind: 'renewed' };
	if (renewal.kind !== 'current') return { kind: 'failed', reason: JSON.stringify(renewal) };
	const retry = await replaySetup(deps, organizationId, deadline);
	return retry.kind === 'stale' ? { kind: 'failed', reason: 'stale' } : retry;
}

export async function runOrganizationRosterBackfill(
	deps: OrganizationRosterBackfillDependencies,
): Promise<OrganizationRosterBackfill> {
	const failed: BackfillFailure[] = [];
	const counts = { replayed: 0, recoveredForgotten: 0, renewed: 0, provisionedFromSettingUp: 0 };
	await visitOrganizations(deps, async (row, deadline) => {
		const outcome = await backfillOne(deps, row, deadline).catch(
			() => ({ kind: 'failed', reason: 'unavailable' }) as const,
		);
		if (outcome.kind === 'failed')
			failed.push({ organizationId: row.id, fleetState: row.fleetState, reason: outcome.reason });
		else counts[outcome.kind] += 1;
	});
	return { ...counts, failed };
}

// Match tool-vault-core's central-portal-rpc-contracts-roster without importing the vault.
const organizationExistsReply = centralStatementDigestRequestSchema.extend({
	result: z.literal('organizationExists'),
	exists: z.boolean(),
});
type RosterRead =
	| { readonly kind: 'answered'; readonly exists: boolean }
	| { readonly kind: 'error'; readonly reason: string };

async function readRoster(
	transport: CentralTransport,
	organizationId: OrganizationId,
	signal: AbortSignal,
): Promise<RosterRead> {
	try {
		const response = await transport.fetch(
			new Request('https://central.internal/internal/organization-roster', {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-central-entry': 'private-mcp-portal' },
				redirect: 'manual',
				body: JSON.stringify({ operation: 'organizationExists', organizationId }),
				signal,
			}),
		);
		if (response.status !== 200) {
			await response.body?.cancel();
			return { kind: 'error', reason: 'unavailable' };
		}
		const reply = organizationExistsReply.safeParse(await response.json().catch(() => null));
		if (!reply.success) return { kind: 'error', reason: 'malformed-reply' };
		if (reply.data.organizationId !== organizationId)
			return { kind: 'error', reason: 'organization-mismatch' };
		return { kind: 'answered', exists: reply.data.exists };
	} catch {
		return { kind: 'error', reason: signal.aborted ? 'timeout' : 'unavailable' };
	}
}

export async function verifyOrganizationRosterCompleteness(
	deps: OrganizationRosterAuditDependencies,
): Promise<OrganizationRosterCompleteness> {
	const missingFromRoster: OrganizationId[] = [];
	const digestErrors: OrganizationError[] = [];
	const rosterErrors: OrganizationError[] = [];
	let centralStampedCount = 0;
	let verifiedInRoster = 0;
	const totalChecked = await visitOrganizations(deps, async ({ id: organizationId }, signal) => {
		const digest = await readDigest(deps, organizationId, signal);
		if (digest.kind === 'none') return;
		if (digest.kind === 'unavailable') {
			digestErrors.push({ organizationId, reason: digest.reason });
			return;
		}
		centralStampedCount += 1;
		const roster = await withinDeadline<RosterRead>(
			signal,
			() => readRoster(deps.transport, organizationId, signal),
			{ kind: 'error', reason: 'timeout' },
		);
		if (roster.kind === 'error') rosterErrors.push({ organizationId, reason: roster.reason });
		else if (roster.exists) verifiedInRoster += 1;
		else missingFromRoster.push(organizationId);
	});
	return {
		totalChecked,
		centralStampedCount,
		verifiedInRoster,
		missingFromRoster,
		digestErrors,
		rosterErrors,
	};
}
