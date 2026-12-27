import type { StandInPortalApproval } from './stand-in-central-portal-approvals';

const id = (tail: string): string => `019a3dce-2000-7000-8000-${tail.padStart(12, '0')}`;

export const portalScenarioWorkspaceId = id('a7');

/** Waiting: the person's own account, with arguments that take three reads. */
export const personalPortalId = id('9500');
/** Waiting: an agent session on a shared account. */
export const sharedPortalId = id('9400');
/** Waiting until its caller gives up. */
export const abandonedPortalId = id('9300');
/** Still `pending` in Central's history although its deadline has passed. */
export const overduePortalId = id('9200');
/** Approved long ago; Central keeps its arguments no longer. */
export const approvedPortalId = id('9100');

/**
 * Longer than two of Central's parts, in characters of one to four UTF-8 bytes, with numbers that
 * parsing would change and a hidden direction mark.
 */
export const longPortalArguments = `{"id":9007199254740993,"ratio":1.0,"to":"ops@acme.example","subject":"Q4 cutover \u202ewindow","body":"${'命令🚀é.'.repeat(24_000)}","last":true}`;
export const sharedPortalArguments = JSON.stringify({ title: 'x'.repeat(200_000), team: 'ENG' });

/** One approval of each kind the page treats differently, for the signed-in person. */
export function portalScenario(personId: string): readonly StandInPortalApproval[] {
	const shared: StandInPortalApproval = {
		storedArguments: sharedPortalArguments,
		approval: {
			approvalId: sharedPortalId,
			operationId: id('9401'),
			workspaceId: portalScenarioWorkspaceId,
			caller: {
				kind: 'machineSession',
				centralSessionId: id('94c1'),
				machineId: id('ab12'),
				routerRunId: null,
			},
			attachmentId: id('9402'),
			alias: 'linear_prod',
			toolName: 'create_issue',
			accountId: id('9403'),
			intentDigest: 'digest',
			requiredApproverPersonId: null,
			state: 'pending',
			resolutionReason: null,
			decidedByPersonId: null,
			decidedAt: null,
			consumedAt: null,
			createdAt: '2026-11-23T12:00:00Z',
			expiresAt: '2099-01-01T00:00:00Z',
		},
	};
	return [
		shared,
		{
			storedArguments: longPortalArguments,
			approval: {
				...shared.approval,
				approvalId: personalPortalId,
				caller: { kind: 'workspaceBot', botId: id('b077') },
				alias: 'gmail_personal',
				toolName: 'send_draft',
				requiredApproverPersonId: personId,
			},
		},
		{
			storedArguments: '{"page":7}',
			approval: {
				...shared.approval,
				approvalId: abandonedPortalId,
				caller: { kind: 'personOauth', personId },
				alias: 'notion',
				toolName: 'archive_page',
				accountId: null,
			},
		},
		{
			storedArguments: '{"late":true}',
			approval: {
				...shared.approval,
				approvalId: overduePortalId,
				toolName: 'close_issue',
				expiresAt: '2026-11-23T12:01:00Z',
			},
		},
		{
			storedArguments: null,
			approval: {
				...shared.approval,
				approvalId: approvedPortalId,
				toolName: 'assign_issue',
				state: 'approved',
				decidedByPersonId: personId,
				decidedAt: '2026-11-23T12:02:00Z',
			},
		},
	];
}
