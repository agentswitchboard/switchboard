import { formatShortId } from '@agent-collaboration/switchboard-auth-ui/admin';
import type {
	MachineWorkspaceOption,
	OrganizationMachineSummary,
} from '@agent-collaboration/switchboard-auth-ui/machines';

import type {
	PersonLinkCallAnswer,
	MachineHarnessSnapshotCursor,
	MachineHarnessSnapshotWire,
	PersonLinkCallBody,
} from '#sign-in-core/person-link/person-link-calls';
import { toOrganizationMachineSummary } from '#sign-in-core/person-link/person-machine-wire';

import type {
	OrganizationAdminCall,
	OrganizationAdminCallOutcome,
	OrganizationAdminLink,
	ConfirmSecondFactor,
} from './organization-admin-calls';
import { matchesCall, PersonLinkQueryFailure } from './person-link-query-factories';

interface MachineClient {
	readonly link: OrganizationAdminLink;
	readonly nextId: () => string;
}

export type MachinesPage =
	| {
			readonly kind: 'loaded';
			readonly machines: readonly OrganizationMachineSummary[];
			readonly next: string | null;
	  }
	| { readonly kind: 'not-permitted' }
	| { readonly kind: 'signed-out' }
	| { readonly kind: 'unavailable'; readonly message: string };

const unavailable = {
	kind: 'unavailable',
	message: 'Machines could not be loaded right now. Try again.',
} satisfies MachinesPage;

export async function loadOrganizationMachinesPage({
	link,
	nextId,
	after,
}: MachineClient & { readonly after?: string }): Promise<MachinesPage> {
	try {
		const result = await link.sendOnce({
			call: 'listOrganizationMachines',
			body: {
				operationId: nextId(),
				limit: 50,
				stateFilter: 'all',
				...(after === undefined ? {} : { after }),
			},
		});
		switch (result.kind) {
			case 'answered':
				return {
					kind: 'loaded',
					machines: result.answer.machines.map((wire) =>
						toOrganizationMachineSummary(wire, formatShortId),
					),
					next: result.answer.next,
				};
			case 'signed-out':
				return result;
			case 'link-refused':
				return result.reason.kind === 'notPermitted' ? { kind: 'not-permitted' } : unavailable;
			case 'not-confirmed':
			case 'unavailable':
				return unavailable;
			default:
				return result satisfies never;
		}
	} catch (error) {
		if (error instanceof PersonLinkQueryFailure) throw error;
		return unavailable;
	}
}

function boardMachineFallbackLabel(id: string): string {
	return `Machine ${formatShortId(id)}`;
}

/** Keep Boards presence independent of the Machines screen's paging and filters. */
export async function loadBoardOrganizationMachines({
	link,
	nextId,
}: MachineClient): Promise<readonly OrganizationMachineSummary[]> {
	const machines: OrganizationMachineSummary[] = [];
	const seenCursors = new Set<string>();
	return readPage(null);

	async function readPage(after: string | null): Promise<readonly OrganizationMachineSummary[]> {
		const result = await link.sendOnce({
			call: 'listOrganizationMachines',
			body: { operationId: nextId(), limit: 100, stateFilter: 'all', after },
		});
		if (result.kind !== 'answered') return [];
		for (const wire of result.answer.machines)
			machines.push(toOrganizationMachineSummary(wire, boardMachineFallbackLabel));
		const { next } = result.answer;
		if (next === null) return machines;
		// An incomplete directory can omit a newer enrollment. Treat its presence as unknown.
		if (seenCursors.has(next) || seenCursors.size >= 19) return [];
		seenCursors.add(next);
		return readPage(next);
	}
}

export function machinePageFailure(page: Exclude<MachinesPage, { kind: 'loaded' }>): {
	readonly kind: 'unavailable';
	readonly message: string;
} {
	switch (page.kind) {
		case 'unavailable':
			return page;
		case 'not-permitted':
			return { kind: 'unavailable', message: 'You do not have permission to view machines.' };
		case 'signed-out':
			return { kind: 'unavailable', message: 'Sign in again to view machines.' };
		default:
			return page satisfies never;
	}
}

export async function loadMachinesKnownWorkspaces({
	link,
	nextId,
}: MachineClient): Promise<readonly MachineWorkspaceOption[]> {
	try {
		const result = await link.sendOnce({
			call: 'listOrganizationWorkspaces',
			body: { operationId: nextId(), limit: 100 },
		});
		return result.kind === 'answered'
			? result.answer.workspaces.flatMap(({ workspace }) =>
					workspace.state === 'active'
						? [{ workspaceId: workspace.workspaceId, workspaceName: workspace.name }]
						: [],
				)
			: [];
	} catch (error) {
		if (error instanceof PersonLinkQueryFailure) throw error;
		return [];
	}
}

type AllowanceAnswer = PersonLinkCallAnswer<'setMachineWorkspaceAllowance'>;
const refusalWords = {
	notPermitted: 'You do not have permission to change workspace access.',
	secondFactorRequired: 'Please confirm your identity again.',
	machineNotFound: 'Machine not found. Refresh the list.',
	machineRevoked: 'This machine has been revoked.',
	workspaceNotFound: 'Workspace not found. Refresh the list.',
	workspaceNotActive: 'This workspace is no longer active.',
	conflict: 'This change conflicts with a previous request. Refresh the list.',
	allowanceLimitReached:
		'This machine has reached its workspace limit. Withdraw access to another workspace first.',
} satisfies Record<Extract<AllowanceAnswer, { result: 'refused' }>['reason']['kind'], string>;

type AllowanceOutcome =
	| {
			readonly kind: 'applied';
			readonly allowance: Extract<AllowanceAnswer, { result: 'applied' }>['allowance'];
	  }
	| { readonly kind: 'failed'; readonly message: string };

export async function setMachineWorkspaceAllowanceWithStepUp({
	link,
	nextId,
	confirmSecondFactor,
	machineId,
	workspaceId,
	state,
}: MachineClient &
	Pick<
		PersonLinkCallBody<'setMachineWorkspaceAllowance'>,
		'machineId' | 'workspaceId' | 'state'
	> & { readonly confirmSecondFactor: ConfirmSecondFactor }): Promise<AllowanceOutcome> {
	const uncertain = {
		kind: 'failed',
		message: 'Could not confirm the access change. Refresh or try again.',
	} satisfies AllowanceOutcome;
	try {
		const result = await link.call(
			{
				call: 'setMachineWorkspaceAllowance',
				body: { operationId: nextId(), machineId, workspaceId, state },
			},
			confirmSecondFactor,
		);
		switch (result.kind) {
			case 'answered':
				return result.answer.result === 'applied'
					? { kind: 'applied', allowance: result.answer.allowance }
					: { kind: 'failed', message: refusalWords[result.answer.reason.kind] };
			case 'not-confirmed':
				return { kind: 'failed', message: 'Workspace access change was not confirmed.' };
			case 'signed-out':
				return { kind: 'failed', message: 'Sign in again to change workspace access.' };
			case 'link-refused':
				return result.reason.kind === 'notPermitted'
					? { kind: 'failed', message: refusalWords.notPermitted }
					: uncertain;
			case 'unavailable':
				return uncertain;
			default:
				return result satisfies never;
		}
	} catch {
		return uncertain;
	}
}

export interface HarnessReader {
	readonly link: OrganizationAdminLink;
	readonly shouldContinue?: (() => boolean) | undefined;
}
type ReadName =
	| 'listMachineHarnessSnapshots'
	| 'readWorkspaceHarnessUsage'
	| 'workspaceExtensions'
	| 'machineOnboarding';

// Query-owned reads use the checked link, which throws on refusals. Keep their exact domain reason.
export async function readHarnessAccount<Name extends ReadName>(
	reader: HarnessReader,
	request: OrganizationAdminCall<Name>,
): Promise<OrganizationAdminCallOutcome<Name>> {
	if (reader.shouldContinue?.() === false) return { kind: 'not-confirmed' };
	try {
		return await reader.link.sendOnce(request, reader.shouldContinue);
	} catch (error) {
		if (matchesCall(error, request.call)) return error.outcome;
		return { kind: 'unavailable' };
	}
}
export const pageCap = 20;
export async function readHarnessPages(
	reader: HarnessReader & { readonly nextId: () => string; readonly workspaceId?: string },
): Promise<readonly MachineHarnessSnapshotWire[] | null> {
	const snapshots: MachineHarnessSnapshotWire[] = [];
	let after: MachineHarnessSnapshotCursor | null = null;
	for (let page = 0; page < pageCap; page++) {
		const params: Pick<
			PersonLinkCallBody<'readWorkspaceHarnessUsage'>,
			'operationId' | 'after' | 'limit'
		> = { operationId: reader.nextId(), after, limit: 100 };
		const response: OrganizationAdminCallOutcome<
			'listMachineHarnessSnapshots' | 'readWorkspaceHarnessUsage'
		> =
			reader.workspaceId === undefined
				? await readHarnessAccount(reader, {
						call: 'listMachineHarnessSnapshots',
						body: { ...params, machineId: null, harness: null },
					})
				: await readHarnessAccount(reader, {
						call: 'readWorkspaceHarnessUsage',
						body: { ...params, workspaceId: reader.workspaceId },
					});
		if (
			response.kind !== 'answered' ||
			response.answer.result !== 'page' ||
			reader.shouldContinue?.() === false
		)
			return null;
		snapshots.push(...response.answer.snapshots);
		after = response.answer.next;
		if (after === null) return snapshots;
	}
	return null;
}
