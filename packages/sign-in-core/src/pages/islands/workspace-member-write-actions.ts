import type { MembersSheetActions } from '#sign-in-core/pages/islands/workspace-members-sheet-binding';
import { uiRoleToWireRole } from '#sign-in-core/pages/islands/workspace-members-view-model';
import type {
	ConfirmSecondFactor,
	ShouldContinue,
	WorkspaceCallOutcome,
	WorkspaceMembershipClient,
} from '#sign-in-core/person-link/workspace-membership-client';
import type {
	WorkspaceMembershipReply,
	WorkspaceMembershipRequest,
} from '#sign-in-core/person-link/workspace-membership-wire';

/**
 * Sends one write with its operation ID, asking for a step-up through `confirm` if needed; a
 * step-up's retry is sent only while `shouldContinue` still holds once the link renewed.
 */
export type MemberWrite = (
	operationId: string,
	confirm: ConfirmSecondFactor,
	shouldContinue: ShouldContinue,
) => Promise<WorkspaceCallOutcome<WorkspaceMembershipReply>>;

export type MemberWriteOperation = Exclude<WorkspaceMembershipRequest['operation'], 'listMembers'>;

/** The members controller's write: the intent names it, so a lost reply's retry reuses its ID. */
export type WriteMember = (
	workspaceId: string,
	intent: readonly [MemberWriteOperation, ...string[]],
	send: MemberWrite,
) => Promise<void>;

/**
 * The sheet's member writes for one workspace, each sent through the controller's `write` with an
 * intent of its operation and target, so repeating the same change reuses its operation ID.
 */
export function memberWriteActions(props: {
	readonly workspaceId: string;
	readonly client: WorkspaceMembershipClient;
	readonly write: WriteMember;
}): Pick<MembersSheetActions, 'addMember' | 'changeRole' | 'remove' | 'leave'> {
	const { workspaceId, client, write } = props;
	return {
		addMember: (personId, role): void => {
			// The sheet speaks the UI's role spelling; central's wire has its own.
			const target = { workspaceId, targetPersonId: personId, role: uiRoleToWireRole(role) };
			void write(
				workspaceId,
				['addMember', workspaceId, personId, role],
				(operationId, confirm, shouldContinue) =>
					client.addMember(
						{ operation: 'addMember', operationId, ...target },
						confirm,
						shouldContinue,
					),
			);
		},
		changeRole: (personId, role): void => {
			const target = { workspaceId, targetPersonId: personId, role: uiRoleToWireRole(role) };
			void write(
				workspaceId,
				['updateMemberRole', workspaceId, personId, role],
				(operationId, confirm, shouldContinue) =>
					client.updateMemberRole(
						{ operation: 'updateMemberRole', operationId, ...target },
						confirm,
						shouldContinue,
					),
			);
		},
		remove: (personId): void => {
			const target = { workspaceId, targetPersonId: personId };
			void write(
				workspaceId,
				['removeMember', workspaceId, personId],
				(operationId, confirm, shouldContinue) =>
					client.removeMember(
						{ operation: 'removeMember', operationId, ...target },
						confirm,
						shouldContinue,
					),
			);
		},
		leave: (): void => {
			void write(workspaceId, ['leaveWorkspace', workspaceId], (operationId) =>
				client.leaveWorkspace({ operation: 'leaveWorkspace', operationId, workspaceId }),
			);
		},
	};
}
