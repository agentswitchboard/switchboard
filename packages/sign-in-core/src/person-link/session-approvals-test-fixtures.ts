import type { SessionActionApprovalRecord } from '#sign-in-core/person-link/session-approvals-wire';

export const sessionWorkspaceId = '01890f2e-7b4c-7cc0-98c4-0000000000a1';
export const sessionApprovalOperationId = '01890f2e-7b4c-7cc0-98c4-0000000000b1';
const secondWorkspaceId = '01890f2e-7b4c-7cc0-98c4-0000000000a2';
const centralSessionId = '01890f2e-7b4c-7cc0-98c4-0000000000f4';
const createdAt = '2026-11-23T12:00:00Z';

export const admissionApproval = {
	approvalId: '01890f2e-7b4c-7cc0-98c4-0000000000d1',
	workspaceId: sessionWorkspaceId,
	workspaceName: 'production-ops',
	machineId: '01890f2e-7b4c-7cc0-98c4-0000000000f2',
	enrollmentId: '01890f2e-7b4c-7cc0-98c4-0000000000f3',
	ownerPersonId: '01890f2e-7b4c-7cc0-98c4-0000000000f5',
	subject: { kind: 'sessionAdmission', harness: 'claude', agentSessionId: 'agent-chat-1' },
	state: 'pending',
	resolutionReason: null,
	decidedByPersonId: null,
	decidedAt: null,
	consumedAt: null,
	expiresAt: '2026-11-23T12:08:00Z',
	createdAt,
	updatedAt: createdAt,
} satisfies SessionActionApprovalRecord;

export const createSessionApproval = {
	...admissionApproval,
	approvalId: '01890f2e-7b4c-7cc0-98c4-0000000000d2',
	subject: {
		kind: 'sessionFullAccess',
		target: {
			kind: 'createSession',
			endpointId: 'codex-local',
			operationId: 'create-1',
			mode: 'fullAccess',
		},
		requestedBySessionId: null,
		note: null,
	},
} satisfies SessionActionApprovalRecord;

export const elevateSessionApproval = {
	...admissionApproval,
	approvalId: '01890f2e-7b4c-7cc0-98c4-0000000000d3',
	workspaceId: secondWorkspaceId,
	workspaceName: 'staging-ops',
	subject: {
		kind: 'sessionFullAccess',
		target: {
			kind: 'elevateSession',
			centralSessionId,
			agentSessionId: 'agent-chat-2',
			mode: 'bypassPermissions',
		},
		requestedBySessionId: centralSessionId,
		note: 'Finish release checks on the build Mac.',
	},
} satisfies SessionActionApprovalRecord;

export const approvedAdmission = {
	...admissionApproval,
	state: 'approved',
	resolutionReason: 'managerApproved',
	decidedByPersonId: admissionApproval.ownerPersonId,
	decidedAt: '2026-11-23T12:01:00Z',
	consumedAt: '2026-11-23T12:02:00Z',
	updatedAt: '2026-11-23T12:02:00Z',
} satisfies SessionActionApprovalRecord;
