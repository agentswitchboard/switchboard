import type { PortalApprovalCardRecord } from './portal-approval-schema';

export const sharedPortalRecord: PortalApprovalCardRecord = {
	kind: 'portalToolApproval',
	requestId: 'portal-shared',
	workspaceId: 'workspace-ops',
	workspace: 'ops',
	caller: { label: 'Agent …94c1', detail: 'Studio Mac' },
	sessionId: 'session-94c1',
	machineId: 'mac-1',
	machineLabel: 'Studio Mac',
	alias: 'linear_prod',
	account: 'shared',
	toolName: 'create_issue',
	status: 'waiting',
	expiresLabel: 'Expires in 14m',
	decidedAt: null,
};

export const personalPortalRecord: PortalApprovalCardRecord = {
	...sharedPortalRecord,
	requestId: 'portal-personal',
	caller: { label: 'Workspace bot', detail: 'Bot …b077' },
	sessionId: null,
	machineId: null,
	machineLabel: null,
	alias: 'gmail_personal',
	account: 'personal',
	toolName: 'send_draft',
};
