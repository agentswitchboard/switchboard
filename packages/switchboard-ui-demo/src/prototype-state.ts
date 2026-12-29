import type {
	ApprovalRequestRecord,
	SessionJoinApprovalRecord,
	WorkspaceJoinRequestRow,
	WorkspaceListItem,
	WorkspaceMemberCandidate,
	WorkspaceRole,
} from '@agent-collaboration/switchboard-auth-ui';
import type { SessionActionApprovalCardRecord } from '@agent-collaboration/switchboard-auth-ui/approvals';
import type { SwitchboardDestination } from '@agent-collaboration/switchboard-ui';

export type PrototypeFlow = 'app' | 'signin' | 'cli' | 'firstrun' | 'stepup';
export type ViewportMode = 'desktop' | 'phone';
/**
 * How a session decision's step-up is shown:
 * - `button-card`: the decision's button arms into `Confirm with passkey`; a passkey that does not
 *   complete unfolds the step-up card inside the approval card.
 * - `button-dialog`: the same armed button; the fallback opens as the step-up dialog.
 * - `inline-card`: the step-up card unfolds above the Approvals list, passkey first.
 * - `dialog`: the step-up dialog opens at once, passkey first.
 */
export type StepUpStyle = 'button-card' | 'button-dialog' | 'inline-card' | 'dialog';
/** The demo's simulated passkey: `fails-first` fails each step-up's first try, then passes. */
export type PasskeyBehavior = 'fails-first' | 'passes';

export interface DeviceApprovalFixture {
	readonly userCode: string;
	readonly machineLabel: string;
	readonly status: 'waiting' | 'approved' | 'denied';
	readonly selectedWorkspaceIds: readonly string[];
}

export interface WorkspaceMemberFixture extends WorkspaceMemberCandidate {
	readonly role: WorkspaceRole;
}

export interface WorkspaceFixture extends WorkspaceListItem {
	readonly members: readonly WorkspaceMemberFixture[];
	readonly joinRequests: readonly WorkspaceJoinRequestRow[];
}

export const DEMO_VIEWER = {
	personId: 'person-avery',
	displayName: 'Avery Morgan',
	email: 'avery@example.test',
} satisfies WorkspaceMemberCandidate;

const DEMO_MANAGER = {
	personId: 'person-jamie',
	displayName: 'Jamie Chen',
	email: 'jamie@example.test',
};
const DEMO_OPERATOR = {
	personId: 'person-riley',
	displayName: 'Riley Brooks',
	email: 'riley@example.test',
};
const DEMO_REQUESTER_MAYA = {
	personId: 'person-maya',
	displayName: 'Maya Patel',
	email: 'maya@example.test',
};
const DEMO_REQUESTER_ELI = {
	personId: 'person-eli',
	displayName: 'Eli Gomez',
	email: 'eli@example.test',
};

export const DEMO_ORGANIZATION_MEMBERS: readonly WorkspaceMemberCandidate[] = [
	DEMO_VIEWER,
	DEMO_MANAGER,
	DEMO_OPERATOR,
	{ personId: 'person-quinn', displayName: 'Quinn Bell', email: 'quinn@example.test' },
	DEMO_REQUESTER_MAYA,
	DEMO_REQUESTER_ELI,
];

function pendingOperatorRequest(
	requester: WorkspaceMemberCandidate,
	note: string,
): WorkspaceJoinRequestRow {
	return {
		joinRequestId: `join-${requester.personId}`,
		requesterPersonId: requester.personId,
		requesterLabel: requester.displayName,
		requestedRole: 'workspace_operator',
		note,
		state: 'pending',
		resolutionReason: null,
	};
}

export interface AuditFixture {
	readonly id: string;
	readonly when: string;
	readonly actor: string;
	readonly change: string;
	readonly target: string;
}

export interface MachineFixture {
	readonly id: string;
	readonly enrollmentId: string;
	readonly shortLabel?: string;
	readonly label: string;
	readonly state: 'connected' | 'revoked';
	readonly workspaces: readonly string[];
	readonly pendingCount: number;
}

export interface PasskeyFixture {
	readonly id: string;
	readonly name: string;
	readonly created: string;
	readonly lastUsed: string;
}

export interface PendingConfirmDialog {
	readonly title: string;
	readonly targetLabel: string;
	readonly targetId: string;
	readonly consequence: string;
	readonly onConfirm: () => void;
}

/** The two agent request kinds this prototype has fixtures for. */
export type PrototypeApprovalRequest = Extract<
	ApprovalRequestRecord,
	{ kind: 'providerApproval' | 'providerQuestion' }
>;

export interface PrototypeState {
	readonly flow: PrototypeFlow;
	readonly viewport: ViewportMode;
	readonly stepUpStyle: StepUpStyle;
	readonly passkeyBehavior: PasskeyBehavior;
	readonly hasFactor: boolean;
	readonly factorTab: 'passkey' | 'totp';
	readonly organizationName: string;
	readonly appRoute: SwitchboardDestination;
	readonly approvalRequests: readonly PrototypeApprovalRequest[];
	readonly deviceApproval: DeviceApprovalFixture;
	readonly sessionActionApprovals: readonly (SessionActionApprovalCardRecord & {
		readonly confirmedMethod?: string;
	})[];
	readonly sessionJoinApproval: SessionJoinApprovalRecord;
	readonly sessionJoinDecidedAt?: string;
	readonly workspaces: readonly WorkspaceFixture[];
	readonly audit: readonly AuditFixture[];
	readonly machines: readonly MachineFixture[];
	readonly passkeys: readonly PasskeyFixture[];
}

export function createInitialPrototypeState(): PrototypeState {
	return {
		flow: 'app',
		viewport: 'desktop',
		stepUpStyle: 'button-dialog',
		passkeyBehavior: 'fails-first',
		hasFactor: true,
		factorTab: 'passkey',
		organizationName: 'staging',
		appRoute: 'approvals',
		approvalRequests: [
			{
				kind: 'providerApproval',
				requestId: 'apr-01a22c',
				workspaceId: 'ws-default',
				workspace: 'default-test',
				originKind: 'machine_session',
				machineId: 'mac-studio-01',
				expiresLabel: 'Expires in 58m',
				status: 'waiting',
				offer: {
					title: 'Run pnpm build & publish preview bundle',
					description: 'Claude Code wants to build the preview on Mac Studio.',
					subject: 'pnpm --filter @agent-collaboration/switchboard-ui build',
					options: [
						{
							id: 1,
							label: 'Allow once',
							effect: 'allow',
							lasts: { kind: 'thisRequest' },
						},
						{
							id: 6,
							label: 'Allow 10 min',
							effect: 'allow',
							lasts: { kind: 'forDuration', durationMinutes: 10, kept: 'agentMemory' },
						},
						{
							id: 2,
							label: 'Allow for session',
							effect: 'allow',
							lasts: { kind: 'thisSession', kept: 'agentMemory' },
						},
						{
							id: 3,
							label: 'Always allow pnpm scripts',
							effect: 'allow',
							lasts: { kind: 'keptUntilChanged', kept: 'agentRulesFile' },
						},
						{
							id: 7,
							label: 'Allow for an unverified duration',
							effect: 'allow',
							lasts: { kind: 'notVerified' },
						},
						{
							id: 4,
							label: 'Decline',
							effect: 'decline',
							lasts: { kind: 'thisRequest' },
						},
						{
							id: 5,
							label: 'Abort turn',
							effect: 'abort',
							lasts: { kind: 'thisTurn', kept: 'nowhere' },
						},
					],
				},
			},
			{
				kind: 'providerQuestion',
				requestId: 'qst-01a22e',
				workspaceId: 'ws-default',
				workspace: 'default-test',
				originKind: 'switchboard_bot',
				machineId: null,
				expiresLabel: 'Expires in 29m',
				status: 'waiting',
				offer: {
					prompt: 'Choose how to roll out the staging release',
					fields: [
						{
							kind: 'text',
							fieldId: 1,
							label: 'Release note',
							description: 'This note appears in the release history.',
							required: true,
						},
						{
							kind: 'boolean',
							fieldId: 2,
							label: 'Run smoke tests immediately',
							description: 'Check staging after deployment without changing data.',
							required: true,
						},
						{
							kind: 'singleChoice',
							fieldId: 3,
							label: 'Rollout target',
							description: 'Choose where to deploy this build.',
							required: true,
							options: [
								{ optionId: 1, label: 'Canary lane' },
								{ optionId: 2, label: 'Full staging' },
							],
						},
					],
				},
			},
			{
				kind: 'providerApproval',
				requestId: 'apr-01a22b',
				workspaceId: 'ws-prod',
				workspace: 'production-ops',
				originKind: 'machine_session',
				machineId: 'mbp-m4-work',
				expiresLabel: 'Expired 12m ago',
				status: 'expired',
				offer: {
					title: 'Restart staging preview worker',
					description: 'Restart the staging Cloudflare worker after the schema rollout.',
					subject: 'wrangler deploy --env staging',
					options: [
						{
							id: 1,
							label: 'Allow once',
							effect: 'allow',
							lasts: { kind: 'thisRequest' },
						},
						{
							id: 2,
							label: 'Decline',
							effect: 'decline',
							lasts: { kind: 'thisRequest' },
						},
					],
				},
			},
		],
		sessionActionApprovals: [
			{
				kind: 'sessionAction',
				requestId: '019a3dce-8b41-7f20-a31c-9e42c17b8a19',
				workspaceId: 'ws-default',
				workspace: 'default-test',
				machineLabel: 'Mac Studio M2 Ultra',
				status: 'waiting',
				expiresLabel: 'Expires in 8m',
				subject: {
					kind: 'sessionAdmission',
					harness: 'codex',
					agentSessionId: '019a3dce-8b41-7f20-a31c-9e42c17b8a20',
				},
				decidedAt: null,
				consumedAt: null,
			},
			{
				kind: 'sessionAction',
				requestId: '019a3dce-8b41-7f20-a31c-9e42c17b8a21',
				workspaceId: 'ws-prod',
				workspace: 'production-ops',
				machineLabel: 'Mac Studio M2 Ultra',
				status: 'waiting',
				expiresLabel: 'Expires in 6m',
				subject: {
					kind: 'sessionFullAccess',
					target: {
						kind: 'elevateSession',
						mode: 'bypassPermissions',
						agentSessionId: '019a3dce-8b41-7f20-a31c-9e42c17b8a22',
						centralSessionId: '019a3dce-8b41-7f20-a31c-9e42c17b8a23',
					},
					requestedBySessionId: null,
					note: 'Run the release checks on the build Mac.',
				},
				decidedAt: null,
				consumedAt: null,
			},
		],
		sessionJoinApproval: {
			requestId: 'apr-session-join',
			workspaceId: 'ws-default',
			workspaceName: 'default-test',
			status: 'waiting',
			expiresLabel: 'Expires in 12m',
			harness: 'codex',
			sessionId: 'cli-release-lead-01',
			machineLabel: 'Mac Studio M2 Ultra',
		},
		deviceApproval: {
			userCode: 'WXYZ-4829',
			machineLabel: 'MacBook Pro M4',
			status: 'waiting',
			selectedWorkspaceIds: ['ws-default'],
		},
		workspaces: [
			{
				id: 'ws-default',
				name: 'default-test',
				description: 'Primary staging workspace for Switchboard CLI runs',
				status: 'active',
				members: [
					{ ...DEMO_VIEWER, role: 'workspace_manager' },
					{ ...DEMO_OPERATOR, role: 'workspace_operator' },
				],
				joinRequests: [
					pendingOperatorRequest(DEMO_REQUESTER_MAYA, 'Help run the release smoke checks.'),
					pendingOperatorRequest(DEMO_REQUESTER_ELI, 'Maintain staging CI runners.'),
				],
			},
			{
				id: 'ws-prod',
				name: 'production-ops',
				description: 'Protected production approvals and fleet coordination',
				status: 'active',
				members: [
					{ ...DEMO_VIEWER, role: 'workspace_operator' },
					{ ...DEMO_MANAGER, role: 'workspace_manager' },
				],
				joinRequests: [],
			},
			{
				id: 'ws-board',
				name: 'design-board',
				description: 'Planning board and workspace bots',
				status: 'active',
				members: [
					{ ...DEMO_VIEWER, role: 'workspace_member' },
					{ ...DEMO_MANAGER, role: 'workspace_manager' },
				],
				joinRequests: [],
			},
			{
				id: 'ws-research',
				name: 'research',
				description: 'A workspace for exploratory work',
				status: 'active',
				members: [{ ...DEMO_MANAGER, role: 'workspace_manager' }],
				joinRequests: [],
			},
			{
				id: 'ws-release',
				name: 'release-lab',
				description: 'A sandbox for release rehearsal',
				status: 'active',
				members: [{ ...DEMO_MANAGER, role: 'workspace_manager' }],
				joinRequests: [pendingOperatorRequest(DEMO_VIEWER, 'Rehearse the next release.')],
			},
		],
		audit: [
			{
				id: '01a22bff-012b',
				when: '2m ago',
				actor: DEMO_VIEWER.displayName,
				change: 'Workspace created',
				target: 'default-test',
			},
			{
				id: '01a22b91-8c04',
				when: '14m ago',
				actor: DEMO_VIEWER.displayName,
				change: 'Machine enrolled',
				target: 'mac-studio-01',
			},
			{
				id: 'pk_01a22a40',
				when: '1h ago',
				actor: DEMO_VIEWER.displayName,
				change: 'Passkey added',
				target: '1Password (MacBook Pro)',
			},
		],
		machines: [
			{
				id: 'mac-studio-01',
				enrollmentId: 'enr-01a22b91',
				shortLabel: 'Mac Studio',
				label: 'Mac Studio M2 Ultra',
				state: 'connected',
				workspaces: ['default-test', 'production-ops'],
				pendingCount: 1,
			},
			{
				id: 'mbp-m4-work',
				enrollmentId: 'enr-01a22a12',
				shortLabel: 'MacBook Pro',
				label: 'MacBook Pro M4',
				state: 'connected',
				workspaces: ['default-test'],
				pendingCount: 0,
			},
		],
		passkeys: [
			{
				id: 'pk-1p',
				name: '1Password — MacBook Pro',
				created: 'Added Nov 30, 2026',
				lastUsed: 'Used 4m ago',
			},
			{
				id: 'pk-tid',
				name: 'Touch ID — Mac Studio',
				created: 'Added Nov 24, 2026',
				lastUsed: 'Used yesterday',
			},
		],
	};
}
