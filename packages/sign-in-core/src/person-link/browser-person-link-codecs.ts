import type {
	PersonLinkCallName,
	PersonLinkCallOutcome,
} from '#sign-in-core/person-link/person-link-calls';
import { sendCallFrame, type CallCodec } from '#sign-in-core/person-link/person-link-core-frame';

// The outgoing call alone selects a codec, before anything reaches the socket.
export const browserCodecs: {
	readonly [Name in PersonLinkCallName]: () => Promise<CallCodec<Name>>;
} = {
	listMachineHarnessSnapshots: async () =>
		(await import('#sign-in-core/person-link/harness-accounts-wire')).harnessAccountsCalls
			.listMachineHarnessSnapshots,
	setMachineProfilePolicy: async () =>
		(await import('#sign-in-core/person-link/harness-accounts-wire')).harnessAccountsCalls
			.setMachineProfilePolicy,
	machineOnboarding: async () =>
		(await import('#sign-in-core/person-link/harness-accounts-wire')).harnessAccountsCalls
			.machineOnboarding,
	readWorkspaceHarnessUsage: async () =>
		(await import('#sign-in-core/person-link/harness-accounts-wire')).harnessAccountsCalls
			.readWorkspaceHarnessUsage,
	workspaceExtensions: async () =>
		(await import('#sign-in-core/person-link/harness-accounts-wire')).harnessAccountsCalls
			.workspaceExtensions,
	organizationTicketSigningKeys: async () =>
		(await import('#sign-in-core/person-link/organization-ticket-signing-keys-wire'))
			.organizationTicketSigningKeysCalls.organizationTicketSigningKeys,
	listOrganizationMachines: async () =>
		(await import('#sign-in-core/person-link/person-machine-wire')).personMachineCalls
			.listOrganizationMachines,
	setMachineWorkspaceAllowance: async () =>
		(await import('#sign-in-core/person-link/person-machine-wire')).personMachineCalls
			.setMachineWorkspaceAllowance,
	listOrganizationWorkspaces: async () =>
		(await import('#sign-in-core/person-link/organization-admin-wire')).organizationAdminCalls
			.listOrganizationWorkspaces,
	createOrganizationWorkspace: async () =>
		(await import('#sign-in-core/person-link/organization-admin-wire')).organizationAdminCalls
			.createOrganizationWorkspace,
	lookupOrganizationWorkspace: async () =>
		(await import('#sign-in-core/person-link/organization-admin-wire')).organizationAdminCalls
			.lookupOrganizationWorkspace,
	readOrganizationChangeRecords: async () =>
		(await import('#sign-in-core/person-link/organization-admin-wire')).organizationAdminCalls
			.readOrganizationChangeRecords,
	revokeOrganizationMachineEnrollment: async () =>
		(await import('#sign-in-core/person-link/organization-admin-wire')).organizationAdminCalls
			.revokeOrganizationMachineEnrollment,
	listPersonApprovals: async () =>
		(await import('#sign-in-core/person-link/person-approval-wire')).personApprovalCalls
			.listPersonApprovals,
	readPersonApproval: async () =>
		(await import('#sign-in-core/person-link/person-approval-wire')).personApprovalCalls
			.readPersonApproval,
	decidePersonApproval: async () =>
		(await import('#sign-in-core/person-link/person-approval-wire')).personApprovalCalls
			.decidePersonApproval,
	workspaceMembership: async () =>
		(await import('#sign-in-core/person-link/workspace-membership-wire')).workspaceGovernanceCalls
			.workspaceMembership,
	workspaceJoinRequest: async () =>
		(await import('#sign-in-core/person-link/workspace-membership-wire')).workspaceGovernanceCalls
			.workspaceJoinRequest,
	personSessionApproval: async () => {
		const wire = await import('#sign-in-core/person-link/session-approvals-wire');
		return {
			body: wire.personSessionApprovalOpSchema,
			answer: wire.personSessionApprovalReplySchema,
		};
	},
	listWorkspaceThreads: async () =>
		(await import('#sign-in-core/person-link/workspace-boards-wire')).workspaceBoardsCalls
			.listWorkspaceThreads,
	listThreadPosts: async () =>
		(await import('#sign-in-core/person-link/workspace-boards-wire')).workspaceBoardsCalls
			.listThreadPosts,
	postToThread: async () =>
		(await import('#sign-in-core/person-link/workspace-boards-wire')).workspaceBoardsCalls
			.postToThread,
	fetchPersonInbox: async () =>
		(await import('#sign-in-core/person-link/workspace-boards-wire')).workspaceBoardsCalls
			.fetchPersonInbox,
	sendPersonDirectNudge: async () =>
		(await import('#sign-in-core/person-link/workspace-boards-wire')).workspaceBoardsCalls
			.sendPersonDirectNudge,
	// Only the approval operations: any other is refused here, before a frame is sent.
	mcpPerson: async () =>
		(await import('#sign-in-core/person-link/mcp-tool-approval-wire')).mcpToolApprovalCodec,
};
export async function callBrowserPersonLink<Name extends PersonLinkCallName>(
	props: Parameters<typeof sendCallFrame<Name>>[0],
): Promise<PersonLinkCallOutcome<Name>> {
	const codec = await browserCodecs[props.call]();
	return sendCallFrame(props, codec);
}
