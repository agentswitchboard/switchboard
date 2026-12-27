import type { McpToolApproval } from '#sign-in-core/person-link/mcp-tool-approval-wire';

const id = (tail: string): string => `019a3dce-2000-7000-8000-${tail.padStart(12, '0')}`;

export const portalWorkspaceId = id('a7');
export const portalMachineId = id('ab12');
export const portalSessionId = id('94c1');
export const portalPersonId = id('f1');

/** A shared account's call by an agent session, waiting. IDs fall as approvals get older. */
export const sharedPortalApproval: McpToolApproval = {
	approvalId: id('e200'),
	operationId: id('e201'),
	workspaceId: portalWorkspaceId,
	caller: {
		kind: 'machineSession',
		centralSessionId: portalSessionId,
		machineId: portalMachineId,
		routerRunId: null,
	},
	attachmentId: id('e202'),
	alias: 'linear_prod',
	toolName: 'create_issue',
	accountId: id('e203'),
	intentDigest: 'digest',
	requiredApproverPersonId: null,
	state: 'pending',
	resolutionReason: null,
	decidedByPersonId: null,
	decidedAt: null,
	consumedAt: null,
	createdAt: '2026-11-23T11:30:00Z',
	expiresAt: '2026-11-23T12:30:00Z',
};

/** The signed-in person's own account, called by the workspace's bot. */
export const personalPortalApproval: McpToolApproval = {
	...sharedPortalApproval,
	approvalId: id('e100'),
	caller: { kind: 'workspaceBot', botId: id('b077') },
	alias: 'gmail_personal',
	toolName: 'send_draft',
	requiredApproverPersonId: portalPersonId,
};

export function endedPortalApproval(
	approval: McpToolApproval,
	state: Exclude<McpToolApproval['state'], 'pending'>,
): McpToolApproval {
	return {
		...approval,
		state,
		decidedByPersonId: portalPersonId,
		decidedAt: '2026-11-23T12:01:00Z',
	};
}
