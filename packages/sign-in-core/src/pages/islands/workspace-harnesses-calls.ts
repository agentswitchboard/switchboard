import type {
	SaveWorkspaceBundleInput,
	WorkspaceHarnessUsageSummary,
	WorkspaceExtensionBundleView,
	WorkspaceUsageCreditsSummaryProps,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import {
	ACCOUNT_HARNESS_KINDS,
	type AccountHarnessKind,
} from '@agent-collaboration/switchboard-auth-ui/machines';

import type {
	MachineHarnessSnapshotWire,
	WorkspaceExtensionProjectionCursor,
	WorkspaceExtensionProjectionRecordWire,
	WorkspaceExtensionsRefusal,
	WorkspaceSkillEntryWire,
	PersonLinkCallBody,
	PersonLinkCallAnswer,
} from '#sign-in-core/person-link/person-link-calls';

import type { ConfirmSecondFactor, OrganizationAdminCallOutcome } from './organization-admin-calls';
import {
	readHarnessAccount,
	readHarnessPages,
	pageCap,
	type HarnessReader,
} from './person-machines-calls';

export function summarizeWorkspaceHarnessUsage(
	workspaceId: string,
	snapshots: readonly MachineHarnessSnapshotWire[],
): WorkspaceHarnessUsageSummary {
	let floorProtectedProfiles = 0;
	let earliestResetAtMs: number | null = null;
	let timeUntilEarliestResetMs: number | null = null;
	const summary: WorkspaceHarnessUsageSummary = {
		workspaceId,
		totalProfiles: 0,
		usableProfiles: 0,
		blockedProfiles: 0,
		creditsBlockedProfiles: 0,
		personalProfiles: 0,
		orgCommercialProfiles: 0,
		harnesses: [],
	};
	for (const harness of ACCOUNT_HARNESS_KINDS) {
		const rows = snapshots.filter((row) => row.harness === harness);
		if (!rows.length) continue;
		const counts = { harness, totalCount: 0, usableCount: 0, creditsBlockedCount: 0 };
		for (const { profiles, exhaustion } of rows) {
			counts.totalCount += profiles.length;
			counts.usableCount += exhaustion.usableCount;
			counts.creditsBlockedCount += exhaustion.blockedWithCreditsCount;
			summary.blockedProfiles += exhaustion.blockedCount;
			const reset = exhaustion.earliestResetAtMs;
			if (reset !== null && (earliestResetAtMs === null || reset < earliestResetAtMs)) {
				earliestResetAtMs = reset;
				timeUntilEarliestResetMs = exhaustion.timeUntilEarliestResetMs;
			}
			for (const profile of profiles) {
				if ((profile.weeklyQuotaFloorBps ?? 0) > 0) floorProtectedProfiles++;
				if (profile.credentialClass.kind === 'personal') summary.personalProfiles++;
				else summary.orgCommercialProfiles++;
			}
		}
		summary.totalProfiles += counts.totalCount;
		summary.usableProfiles += counts.usableCount;
		summary.creditsBlockedProfiles += counts.creditsBlockedCount;
		summary.harnesses.push(counts);
	}
	return { ...summary, earliestResetAtMs, timeUntilEarliestResetMs, floorProtectedProfiles };
}

export async function loadWorkspaceHarnessUsage(
	input: HarnessReader & { readonly nextId: () => string; readonly workspaceId: string },
): Promise<WorkspaceUsageCreditsSummaryProps['view']> {
	const rows = await readHarnessPages(input);
	return rows
		? { kind: 'ready', summary: summarizeWorkspaceHarnessUsage(input.workspaceId, rows) }
		: { kind: 'unavailable', message: 'Workspace usage could not be loaded.' };
}

const refusalWords = {
	notPermitted: 'You do not have access to these workspace skills.',
	authorityLapsed: 'Your access changed. Sign in again.',
	secondFactorRequired: 'Confirm your identity to continue.',
	notWorkspaceManager: 'Only a workspace manager can update skills.',
	notMachineOwner: 'Only the Mac owner can sync skills.',
	workspaceNotFound: 'Workspace not found. Refresh the list.',
	workspaceArchived: 'This workspace is archived.',
	machineNotAllowed: 'This Mac has no access to the workspace.',
	machineOffline: 'Reconnect the Mac to sync skills.',
	machineCapabilityUnsupported: 'This Mac does not support skills sync.',
	revisionConflict: 'The bundle changed. Reload the latest revision before editing.',
	bundleNotFound: 'No skills bundle exists for this workspace.',
	invalidSkillBundle:
		'Check skill names and documentation. Only non-executable skill files are allowed.',
	invalidCursor: 'The projections changed. Reload them.',
} satisfies Record<WorkspaceExtensionsRefusal['kind'], string>;
type ExtensionResult = OrganizationAdminCallOutcome<'workspaceExtensions'>;
type Unavailable = { kind: 'unavailable'; message: string };
function unavailable(response?: ExtensionResult): Unavailable {
	if (response?.kind === 'answered' && response.answer.result === 'refused')
		return { kind: 'unavailable', message: refusalWords[response.answer.reason.kind] };
	return {
		kind: 'unavailable',
		message:
			response?.kind === 'not-confirmed'
				? 'Confirm your identity to continue.'
				: 'Could not confirm the workspace skills request. Refresh and try again.',
	};
}
type LoadedExtensions = {
	kind: 'ready';
	bundle: WorkspaceExtensionBundleView;
	skills: readonly WorkspaceSkillEntryWire[];
};
async function skillDigest(skill: WorkspaceSkillEntryWire): Promise<string> {
	const payload = skill.relativeFiles
		.toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
		.map(({ path, content }) => path + '\0' + content)
		.join('');
	const digest = await crypto.subtle.digest('SHA-512', new TextEncoder().encode(payload));
	return Array.from(new Uint8Array(digest), (byte: number): string =>
		byte.toString(16).padStart(2, '0'),
	).join('');
}

export async function loadWorkspaceExtensions(
	input: HarnessReader & {
		readonly workspaceId: string;
		readonly workspaceName: string;
		readonly machineLabelsById: ReadonlyMap<string, string>;
	},
): Promise<LoadedExtensions | Unavailable> {
	const { workspaceId, workspaceName, machineLabelsById } = input;
	const read = await readHarnessAccount(input, {
		call: 'workspaceExtensions',
		body: { operation: 'readBundle', workspaceId },
	});
	if (read.kind !== 'answered') return unavailable(read);
	const answer = read.answer;
	if (
		answer.result !== 'bundle' &&
		!(answer.result === 'refused' && answer.reason.kind === 'bundleNotFound')
	)
		return unavailable(read);
	const source = answer.result === 'bundle' ? answer.bundle : null;
	if (source && source.workspaceId !== workspaceId) return unavailable();
	const skills = source?.skills ?? [];
	const projections: WorkspaceExtensionProjectionRecordWire[] = [];
	let after: WorkspaceExtensionProjectionCursor | null = null;
	for (let page = 0; page < pageCap; page++) {
		const result: ExtensionResult = await readHarnessAccount(input, {
			call: 'workspaceExtensions',
			body: { operation: 'listProjections', workspaceId, machineId: null, limit: 100, after },
		});
		if (result.kind !== 'answered' || result.answer.result !== 'projections')
			return unavailable(result);
		if (
			result.answer.projections.some((row) => row.workspaceId !== workspaceId) ||
			input.shouldContinue?.() === false
		)
			return unavailable();
		projections.push(...result.answer.projections);
		after = result.answer.next;
		if (!after) break;
	}
	if (after) return unavailable();
	return {
		kind: 'ready',
		skills,
		bundle: {
			workspaceId,
			workspaceName,
			revision: source?.bundleRevision ?? 0,
			sha512Digest: source?.digest ?? null,
			skills: await Promise.all(
				skills.map(async (skill: WorkspaceSkillEntryWire) => ({
					name: skill.name,
					description:
						'SKILL.md · ' +
						skill.relativeFiles.length +
						(skill.relativeFiles.length === 1 ? ' file' : ' files'),
					sha512: await skillDigest(skill),
				})),
			),
			projections: projections.map((row) => ({
				machineId: row.machineId,
				machineLabel: machineLabelsById.get(row.machineId) ?? row.machineId,
				harness: row.harness,
				revision: row.observedRevision ?? 0,
				state: row.state,
				lastErrorCode: row.lastErrorCode,
				observedDigest: row.observedDigest,
			})),
		},
	};
}
interface Writer extends HarnessReader {
	readonly nextId: () => string;
	readonly confirmSecondFactor: ConfirmSecondFactor;
}
type WriteOutcome = { kind: 'succeeded' } | { kind: 'failed'; message: string };
async function writeExtension(
	input: Writer,
	body: Extract<PersonLinkCallBody<'workspaceExtensions'>, { operationId: string }>,
): Promise<WriteOutcome> {
	let response: ExtensionResult;
	try {
		response = await input.link.call(
			{ call: 'workspaceExtensions', body },
			input.confirmSecondFactor,
			input.shouldContinue,
		);
	} catch {
		return { kind: 'failed', message: unavailable().message };
	}
	if (response.kind === 'answered') {
		const answer: PersonLinkCallAnswer<'workspaceExtensions'> = response.answer;
		if (
			body.operation === 'upsertBundle'
				? answer.result === 'bundle' && answer.bundle.workspaceId === body.workspaceId
				: answer.result === 'syncRequested'
		)
			return { kind: 'succeeded' };
	}
	return { kind: 'failed', message: unavailable(response).message };
}
export function upsertWorkspaceExtensionsBundleWithStepUp(
	input: Writer & SaveWorkspaceBundleInput,
): Promise<WriteOutcome> {
	return writeExtension(input, {
		operation: 'upsertBundle',
		operationId: input.nextId(),
		workspaceId: input.workspaceId,
		expectedRevision: input.expectedRevision,
		skills: input.skills.map(({ name, relativeFiles }) => ({
			name,
			relativeFiles: [...relativeFiles],
		})),
	});
}
export function triggerWorkspaceExtensionsSyncWithStepUp(
	input: Writer & {
		readonly workspaceId: string;
		readonly machineId: string;
		readonly harness: AccountHarnessKind | null;
	},
): Promise<WriteOutcome> {
	return writeExtension(input, {
		operation: 'triggerSync',
		operationId: input.nextId(),
		workspaceId: input.workspaceId,
		machineId: input.machineId,
		harness: input.harness,
	});
}
