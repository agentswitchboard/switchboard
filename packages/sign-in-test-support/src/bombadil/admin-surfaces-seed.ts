/**
 * The admin surfaces' starting state, shared by their browser entry and their server: synthetic
 * workspaces, members, join requests, people, passkeys and change records. Machines are covered
 * through the real enrollment-revoke control the live `/organization-admin` page mounts.
 */
import type {
	AuditChangeRow,
	PasskeyListItem,
	PersonMemberRow,
	WorkspaceJoinRequestRow,
	WorkspaceListItem,
	WorkspaceMemberRow,
	WorkspaceMembershipStatus,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import { z } from 'zod';

export const adminFixtureWorkspaces: readonly WorkspaceListItem[] = [
	{ id: 'ws-staging', name: 'staging', description: 'Staging verification', status: 'Active' },
	{
		id: 'ws-production-ops',
		name: 'production-ops',
		description: 'Production operations',
		status: 'Active',
	},
	{ id: 'ws-archive', name: 'archive-2025', description: 'Last year', status: 'Active' },
];

export const adminFixtureMembership: Readonly<Record<string, WorkspaceMembershipStatus>> = {
	'ws-staging': { kind: 'joined', role: 'workspace_manager' },
	'ws-production-ops': { kind: 'joined', role: 'workspace_manager' },
	'ws-archive': { kind: 'notJoined', canJoinAsOwner: true, archived: false },
};

export const adminFixtureWorkspaceMembers: Readonly<Record<string, readonly WorkspaceMemberRow[]>> =
	{
		'ws-staging': [
			{
				membershipId: 'mem-staging-1',
				personId: 'person-operator',
				displayName: 'Operator',
				email: 'operator@example.invalid',
				role: 'workspace_manager',
				isSelf: true,
				isLastWorkspaceManager: false,
			},
			{
				membershipId: 'mem-staging-2',
				personId: 'person-reviewer',
				displayName: 'Reviewer',
				email: 'reviewer@example.invalid',
				role: 'workspace_manager',
				isSelf: false,
				isLastWorkspaceManager: false,
			},
		],
		'ws-production-ops': [
			{
				membershipId: 'mem-prod-1',
				personId: 'person-operator',
				displayName: 'Operator',
				email: 'operator@example.invalid',
				role: 'workspace_manager',
				isSelf: true,
				isLastWorkspaceManager: true,
			},
		],
	};

export const adminFixtureJoinRequests: Readonly<
	Record<string, readonly WorkspaceJoinRequestRow[]>
> = {
	'ws-staging': [
		{
			joinRequestId: 'join-staging-1',
			requesterPersonId: 'person-builder',
			requesterLabel: 'Builder',
			requestedRole: 'workspace_operator',
			note: 'Needs to run the preview build.',
			state: 'pending',
			resolutionReason: null,
		},
	],
	'ws-production-ops': [
		{
			joinRequestId: 'join-prod-1',
			requesterPersonId: 'person-oncall',
			requesterLabel: 'On-call',
			requestedRole: 'workspace_operator',
			note: null,
			state: 'pending',
			resolutionReason: null,
		},
		{
			joinRequestId: 'join-prod-2',
			requesterPersonId: 'person-former',
			requesterLabel: null,
			requestedRole: 'workspace_operator',
			note: null,
			state: 'expired',
			resolutionReason: null,
		},
	],
};

export const adminFixturePeople: readonly PersonMemberRow[] = [
	{
		id: 'person-operator',
		name: 'Operator',
		email: 'operator@example.invalid',
		roleLabel: 'Owner',
	},
	{
		id: 'person-reviewer',
		name: 'Reviewer',
		email: 'reviewer@example.invalid',
		roleLabel: 'Admin',
		removable: true,
	},
	{
		id: 'person-builder',
		name: 'Builder',
		email: 'builder@example.invalid',
		roleLabel: 'Member',
		removable: true,
	},
];

export const adminFixturePasskeys: readonly PasskeyListItem[] = [
	{ id: 'passkey-1', name: 'Work laptop', created: '2026-11-02', lastUsed: '2026-12-07' },
	{ id: 'passkey-2', name: 'Security key', created: '2026-11-10', lastUsed: '2026-12-01' },
];

export const adminFixtureAudit: readonly AuditChangeRow[] = [
	{
		id: 'audit-1',
		when: '2026-12-07 09:12',
		actor: 'Operator',
		change: 'workspaceCreated',
		target: 'production-ops',
	},
];

/** Enrollment ID of `mac-studio-01`, pre-filled in the revoke control. */
export const adminFixtureEnrollmentId = '019a3dce-1111-7111-8111-000000000001';

/** The wire body the admin fixture posts for each state-changing action. */
export const adminFixtureEventSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('workspaceCreated'), name: z.string().min(1) }),
	z.strictObject({ kind: z.literal('workspaceJoined'), workspaceId: z.string().min(1) }),
	z.strictObject({
		kind: z.literal('joinRequestDecided'),
		joinRequestId: z.string().min(1),
		decision: z.enum(['approve', 'decline']),
	}),
	z.strictObject({ kind: z.literal('machineRevoked'), enrollmentId: z.string().min(1) }),
	z.strictObject({ kind: z.literal('memberRemoved'), email: z.string().min(1) }),
	z.strictObject({ kind: z.literal('passkeyRemoved'), passkeyId: z.string().min(1) }),
]);
export type AdminFixtureEvent = z.infer<typeof adminFixtureEventSchema>;
