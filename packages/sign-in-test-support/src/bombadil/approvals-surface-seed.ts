/**
 * The approvals surface's starting state, shared by its browser entry and its server: synthetic
 * requests across the `staging` and `production-ops` workspaces, waiting and expired, covering
 * provider approval, provider question and the D119 session-admission and full-access kinds.
 */
import type {
	ApprovalRequestRecord,
	SessionActionApprovalCardRecord,
	SessionActionApprovalDecision,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import { z } from 'zod';

export const approvalsFixtureOrganizationId = 'org-bombadil-fixture';
export const approvalsFixtureWorkspaces = ['staging', 'production-ops'] as const;

export const approvalsFixtureProviderRequests: readonly ApprovalRequestRecord[] = [
	{
		kind: 'providerApproval',
		requestId: 'apr-bombadil-1',
		workspaceId: 'ws-staging',
		workspace: 'staging',
		originKind: 'machine_session',
		machineId: 'mac-studio-01',
		expiresLabel: 'Expires in 45m',
		status: 'waiting',
		offer: {
			title: 'Run staging preview build',
			subject: 'pnpm --filter @agent-collaboration/switchboard-ui build',
			options: [
				{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
	},
	{
		kind: 'providerQuestion',
		requestId: 'qst-bombadil-2',
		workspaceId: 'ws-staging',
		workspace: 'staging',
		originKind: 'switchboard_bot',
		machineId: null,
		expiresLabel: 'Expires in 25m',
		status: 'waiting',
		offer: {
			prompt: 'Confirm the staging verification lane',
			fields: [
				{
					kind: 'singleChoice',
					fieldId: 1,
					label: 'Target lane',
					description: 'Choose which staging lane runs first.',
					required: true,
					options: [
						{ optionId: 1, label: 'Canary' },
						{ optionId: 2, label: 'Full' },
					],
				},
			],
		},
	},
	{
		kind: 'providerApproval',
		requestId: 'apr-bombadil-3',
		workspaceId: 'ws-production-ops',
		workspace: 'production-ops',
		originKind: 'machine_session',
		machineId: 'mbp-m4-work',
		expiresLabel: 'Expires in 15m',
		status: 'waiting',
		offer: {
			title: 'Start a review session',
			subject: 'workspace:production-ops / review-session',
			options: [
				{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
	},
	{
		kind: 'providerApproval',
		requestId: 'apr-bombadil-4',
		workspaceId: 'ws-production-ops',
		workspace: 'production-ops',
		originKind: 'machine_session',
		machineId: 'mbp-m4-work',
		expiresLabel: 'Expired 10m ago',
		status: 'expired',
		offer: {
			title: 'Restart preview worker',
			subject: 'wrangler deploy --env preview',
			options: [
				{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
	},
];

export const approvalsFixtureSessionActions: readonly SessionActionApprovalCardRecord[] = [
	{
		kind: 'sessionAction',
		requestId: 'ses-bombadil-5',
		workspaceId: 'ws-staging',
		workspace: 'staging',
		machineLabel: 'mac-studio-01',
		status: 'waiting',
		subject: { kind: 'sessionAdmission', agentSessionId: 'agent-session-5', harness: 'claude' },
		expiresLabel: 'Expires in 20m',
		decidedAt: null,
		consumedAt: null,
	},
	{
		kind: 'sessionAction',
		requestId: 'ses-bombadil-6',
		workspaceId: 'ws-production-ops',
		workspace: 'production-ops',
		machineLabel: 'mbp-m4-work',
		status: 'waiting',
		subject: {
			kind: 'sessionFullAccess',
			target: {
				kind: 'elevateSession',
				centralSessionId: 'central-session-6',
				agentSessionId: 'agent-session-6',
				mode: 'full-access',
			},
			requestedBySessionId: null,
			note: 'Needs write access to rotate preview secrets.',
		},
		expiresLabel: 'Expires in 30m',
		decidedAt: null,
		consumedAt: null,
	},
	{
		kind: 'sessionAction',
		requestId: 'ses-bombadil-7',
		workspaceId: 'ws-staging',
		workspace: 'staging',
		machineLabel: 'mac-studio-01',
		status: 'expired',
		subject: { kind: 'sessionAdmission', agentSessionId: 'agent-session-7', harness: 'codex' },
		expiresLabel: 'Expired 5m ago',
		decidedAt: null,
		consumedAt: null,
	},
];

/** Waiting requests at the start: the shell's Approvals badge shows this number. */
export const approvalsFixtureInitialPendingCount =
	approvalsFixtureProviderRequests.filter((record) => record.status === 'waiting').length +
	approvalsFixtureSessionActions.filter((record) => record.status === 'waiting').length;

/** The wire body the fixture posts for a session-action decision. */
export const approvalsSessionDecisionPostSchema = z.strictObject({
	kind: z.literal('sessionAction'),
	requestId: z.string().min(1),
	decision: z.enum(['approve', 'decline']) satisfies z.ZodType<SessionActionApprovalDecision>,
});
export type ApprovalsSessionDecisionPost = z.infer<typeof approvalsSessionDecisionPostSchema>;
