import type { PersonLinkCallName } from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import type { OrganizationAdminCall } from './organization-admin-calls';
export const mcpPerson = 'mcpPerson';
export const listMachineHarnessSnapshots = 'listMachineHarnessSnapshots';
export const setMachineProfilePolicy = 'setMachineProfilePolicy';
export const machineOnboarding = 'machineOnboarding';
export const readWorkspaceHarnessUsage = 'readWorkspaceHarnessUsage';
export const workspaceExtensions = 'workspaceExtensions';
export const organizationTicketSigningKeys = 'organizationTicketSigningKeys';
export const listOrganizationMachines = 'listOrganizationMachines';
export const listOrganizationWorkspaces = 'listOrganizationWorkspaces';
export const readOrganizationChangeRecords = 'readOrganizationChangeRecords';
export const lookupOrganizationWorkspace = 'lookupOrganizationWorkspace';
export const listPersonApprovals = 'listPersonApprovals';
export const readPersonApproval = 'readPersonApproval';
export const personSessionApproval = 'personSessionApproval';
export const listWorkspaceThreads = 'listWorkspaceThreads';
export const fetchPersonInbox = 'fetchPersonInbox';
export const listThreadPosts = 'listThreadPosts';
export const workspaceJoinRequest = 'workspaceJoinRequest';
export const workspaceMembership = 'workspaceMembership';
export const setMachineWorkspaceAllowance = 'setMachineWorkspaceAllowance';
export const createOrganizationWorkspace = 'createOrganizationWorkspace';
export const revokeOrganizationMachineEnrollment = 'revokeOrganizationMachineEnrollment';
export const decidePersonApproval = 'decidePersonApproval';
export const postToThread = 'postToThread';
export const sendPersonDirectNudge = 'sendPersonDirectNudge';
export function semanticParams(params: object): object {
	return Object.fromEntries(
		Object.entries(params).filter(([name]) => name !== 'operationId' && name !== 'correlationId'),
	);
}

type CentralKey = readonly ['central', number, OrganizationId, PersonLinkCallName, object];
export function centralQueryKey(
	sessionGeneration: number,
	organizationId: OrganizationId,
	callName: PersonLinkCallName,
	params: object,
): CentralKey {
	return ['central', sessionGeneration, organizationId, callName, semanticParams(params)];
}
export function signInQueryKey(
	sessionGeneration: number,
	endpoint: string,
	params: object,
): readonly ['sign-in', number, string, object] {
	return ['sign-in', sessionGeneration, endpoint, semanticParams(params)];
}
export function invalidationTargetsForMutation(
	call: PersonLinkCallName,
): 'organization-namespace' | readonly PersonLinkCallName[] {
	switch (call) {
		case mcpPerson:
			return [mcpPerson];
		case setMachineProfilePolicy:
		case machineOnboarding:
			return [listMachineHarnessSnapshots, readWorkspaceHarnessUsage];
		case workspaceExtensions:
			return [workspaceExtensions];
		case organizationTicketSigningKeys:
			return [organizationTicketSigningKeys, readOrganizationChangeRecords];
		case postToThread:
			return [listThreadPosts, listWorkspaceThreads, fetchPersonInbox];
		case sendPersonDirectNudge:
			return [fetchPersonInbox];
		case decidePersonApproval:
			return [listPersonApprovals, readPersonApproval];
		case personSessionApproval:
			return [personSessionApproval];
		case setMachineWorkspaceAllowance:
		case createOrganizationWorkspace:
		case revokeOrganizationMachineEnrollment:
		case workspaceMembership:
		case workspaceJoinRequest:
			return 'organization-namespace';
		case readWorkspaceHarnessUsage:
		case listMachineHarnessSnapshots:
		case listOrganizationMachines:
		case fetchPersonInbox:
		case listOrganizationWorkspaces:
		case listPersonApprovals:
		case listThreadPosts:
		case listWorkspaceThreads:
		case lookupOrganizationWorkspace:
		case readOrganizationChangeRecords:
		case readPersonApproval:
			return [];
		default:
			return call satisfies never;
	}
}
export function retainedWriteKey(
	request: OrganizationAdminCall<PersonLinkCallName>,
): string | undefined {
	const { call, body } = request;
	switch (call) {
		case organizationTicketSigningKeys:
			return 'operationId' in body && 'operation' in body
				? JSON.stringify([call, body.operation, 'kid' in body ? body.kid : null])
				: undefined;
		case setMachineProfilePolicy:
			return 'profileId' in body && 'machineId' in body && 'harness' in body
				? JSON.stringify([call, body.machineId, body.harness, body.profileId])
				: undefined;
		case machineOnboarding:
			return 'operation' in body
				? JSON.stringify([
						call,
						body.operation,
						'machineId' in body ? body.machineId : null,
						'harness' in body ? body.harness : null,
						'ceremonyId' in body ? body.ceremonyId : null,
					])
				: undefined;
		case workspaceExtensions:
			return 'operation' in body && 'workspaceId' in body
				? JSON.stringify([
						call,
						body.operation,
						body.workspaceId,
						'machineId' in body ? body.machineId : null,
						'harness' in body ? body.harness : null,
					])
				: undefined;
		case mcpPerson:
			return 'operation' in body && body.operation === 'decideMcpToolApproval'
				? call + ':' + body.operation + ':' + body.approvalId
				: undefined;
		case decidePersonApproval:
			return 'requestId' in body ? call + body.requestId : undefined;
		case personSessionApproval:
			return 'approvalId' in body ? call + body.approvalId : undefined;
		case workspaceMembership:
		case workspaceJoinRequest:
			return 'operation' in body
				? JSON.stringify([
						call,
						body.operation,
						'workspaceId' in body ? body.workspaceId : null,
						'targetPersonId' in body ? body.targetPersonId : null,
						'joinRequestId' in body ? body.joinRequestId : null,
					])
				: undefined;
		case setMachineWorkspaceAllowance:
			return 'machineId' in body && 'workspaceId' in body
				? JSON.stringify([call, body.machineId, body.workspaceId])
				: undefined;
		case revokeOrganizationMachineEnrollment:
			return 'enrollmentId' in body ? call + ':' + body.enrollmentId : undefined;
		case readWorkspaceHarnessUsage:
		case listMachineHarnessSnapshots:
		case listOrganizationMachines:
		case createOrganizationWorkspace:
		case postToThread:
		case sendPersonDirectNudge:
		case fetchPersonInbox:
		case listOrganizationWorkspaces:
		case listPersonApprovals:
		case listThreadPosts:
		case listWorkspaceThreads:
		case lookupOrganizationWorkspace:
		case readOrganizationChangeRecords:
		case readPersonApproval:
			return undefined;
		default:
			return call satisfies never;
	}
}
