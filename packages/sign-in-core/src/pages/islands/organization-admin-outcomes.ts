import { fleetAdminCreateWords } from '#sign-in-core/organizations/fleet-admin-create-words';

import type {
	CreateWorkspaceOutcome,
	RevokeMachineEnrollmentOutcome,
} from './organization-admin-calls';

const confirmationLabels: Readonly<Record<string, string>> = {
	setMachineWorkspaceAllowance: 'Confirm workspace access change',
	createOrganizationWorkspace: 'Confirm workspace creation',
	revokeOrganizationMachineEnrollment: 'Confirm machine enrollment revocation',
	addMember: 'Confirm adding a workspace member',
	removeMember: 'Confirm removing a workspace member',
	updateMemberRole: 'Confirm the workspace role change',
	joinWorkspaceAsOwner: 'Confirm joining this workspace',
	decideJoinRequest: 'Confirm the join request decision',
};
export function workspaceConfirmationHeading(action: string): string {
	return confirmationLabels[action] ?? 'Confirm your changes';
}

export function createOutcomeWords(outcome: CreateWorkspaceOutcome): string {
	switch (outcome.kind) {
		case 'created':
			return fleetAdminCreateWords.created;
		case 'name-in-use':
			return fleetAdminCreateWords.nameInUse;
		case 'name-in-use-unconfirmed':
			return 'Central could not confirm whether this request already created the workspace. Try again; it will not create two.';
		case 'conflict':
			return fleetAdminCreateWords.conflict;
		case 'refused':
			return `Central refused: ${outcome.reason}`;
		case 'not-confirmed':
			return 'Not confirmed; nothing was sent.';
		case 'unavailable':
			return 'Central is unavailable. Try again.';
		default:
			return outcome satisfies never;
	}
}

export function revokeOutcomeWords(outcome: RevokeMachineEnrollmentOutcome): string {
	switch (outcome.kind) {
		case 'revoked':
			return 'Machine enrollment revoked.';
		case 'not-found':
			return 'No active enrollment matched that ID.';
		case 'already-ended':
			return 'That machine enrollment was already ended.';
		case 'refused':
			return `Central refused: ${outcome.reason}`;
		case 'not-confirmed':
			return 'Not confirmed; nothing was sent.';
		case 'unavailable':
			return 'Central is unavailable. Try again.';
		default:
			return outcome satisfies never;
	}
}
