import type {
	ConfirmSecondFactor,
	OrganizationAdminLink,
} from '#sign-in-core/pages/islands/organization-admin-calls';

import {
	createOrganizationWorkspace,
	type CreateWorkspaceOutcome,
} from '../../live-sync/organization-admin-manage-calls';
import type { CardCommitPort, CardValues, CommitOutcome } from './card-commit-ports';

/** Each create-workspace outcome as the card reports it (program-design `#contracts`). */
export function commitOutcomeOfCreateWorkspace(outcome: CreateWorkspaceOutcome): CommitOutcome {
	switch (outcome.kind) {
		case 'created':
			return { kind: 'committed' };
		case 'name-in-use':
			return {
				kind: 'rejected',
				message: 'A workspace with that name already exists.',
				nextAttemptNeedsNewId: true,
			};
		case 'conflict':
			return {
				kind: 'rejected',
				message: 'Another workspace changed. Try again.',
				nextAttemptNeedsNewId: true,
			};
		case 'refused':
			if (outcome.reason === 'centralFault') return { kind: 'unconfirmed' };
			return {
				kind: 'rejected',
				message: 'Switchboard couldn’t create this workspace.',
				nextAttemptNeedsNewId: false,
			};
		// Each leaves the attempt open: the same operation id is safe to send again.
		case 'name-in-use-unconfirmed':
		case 'unavailable':
		case 'not-confirmed':
			return { kind: 'unconfirmed' };
		default:
			return outcome satisfies never;
	}
}

/**
 * New workspace from any signed-in page (A3): the very call the Workspaces create sheet makes,
 * over the shell's person link, with the attempt id as its operation id and the person's own
 * second-factor confirmation. Settling sends the same create again with the saved id: central
 * answers an earlier send of it as created, so a reload never makes two workspaces (R19).
 */
export function createWorkspaceCommitPort(props: {
	readonly link: OrganizationAdminLink;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	/** The draft's current values, read when settling after a page load. */
	readonly currentValues: () => CardValues;
}): CardCommitPort {
	async function createWithOperationId(
		values: CardValues,
		attemptId: string,
	): Promise<CommitOutcome> {
		let outcome: CreateWorkspaceOutcome;
		try {
			outcome = await createOrganizationWorkspace({
				link: props.link,
				confirmSecondFactor: props.confirmSecondFactor,
				body: {
					operationId: attemptId,
					name: values['name'] ?? '',
					description: values['description'] ?? '',
				},
			});
		} catch {
			outcome = { kind: 'unavailable' };
		}
		return commitOutcomeOfCreateWorkspace(outcome);
	}
	return {
		run: createWithOperationId,
		settle: (attemptId): Promise<CommitOutcome> =>
			createWithOperationId(props.currentValues(), attemptId),
	};
}
