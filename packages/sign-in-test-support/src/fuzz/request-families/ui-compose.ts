import { jsonFamily } from './request-family';

export const requestFamily = jsonFamily('/api/ui/compose', () => ({
	submissionId: '11111111-1111-4111-8111-111111111111',
	prompt: 'Show pending approvals',
	destination: 'approvals',
	organizationName: 'Sunstack',
	viewerRole: 'owner',
	activeProposalKind: null,
	knownWorkspaces: [],
	knownPasskeys: [],
	pendingApprovalCount: 0,
}));
