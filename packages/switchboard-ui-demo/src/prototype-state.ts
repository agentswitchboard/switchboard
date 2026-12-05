import type {
	ApprovalRequestRecord,
	SwitchboardComposedView,
} from '@agent-collaboration/switchboard-auth-ui';
import type { SwitchboardDestination } from '@agent-collaboration/switchboard-ui';

export type PrototypeFlow = 'fonts' | 'signin' | 'cli' | 'oauth' | 'firstrun' | 'stepup' | 'app';
export type FontPreset = 'native' | 'geist' | 'inter' | 'plex';
export type PasskeyOutcomeSim = 'success' | 'timeout' | 'nopasskey';
export type ViewportMode = 'desktop' | 'phone';
export type InboxMode = 'populated' | 'empty';

export interface DeviceApprovalFixture {
	readonly id: string;
	readonly userCode: string;
	readonly machineLabel: string;
	readonly status: 'waiting' | 'approved' | 'denied';
	readonly selectedWorkspaceId: string;
}

export interface WorkspaceFixture {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly status: 'active';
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

export interface PrototypeState {
	readonly flow: PrototypeFlow;
	readonly fontPreset: FontPreset;
	readonly viewport: ViewportMode;
	readonly sidebarHidden: boolean;
	readonly passkeySim: PasskeyOutcomeSim;
	readonly turnstileVisible: boolean;
	readonly hasFactor: boolean;
	readonly inboxMode: InboxMode;
	readonly showOAuthHint: boolean;
	readonly factorTab: 'passkey' | 'totp';
	readonly organizationName: string;
	readonly appRoute: SwitchboardDestination;
	readonly activeView: SwitchboardComposedView | null;
	readonly approvalRequests: readonly ApprovalRequestRecord[];
	readonly deviceApproval: DeviceApprovalFixture;
	readonly workspaces: readonly WorkspaceFixture[];
	readonly audit: readonly AuditFixture[];
	readonly machines: readonly MachineFixture[];
	readonly passkeys: readonly PasskeyFixture[];
}

export const SCREEN_NOTES: Readonly<Record<PrototypeFlow, string>> = {
	fonts:
		'Compare Agent Studio native fonts (SF Pro + SF Mono) against Geist, Inter + JetBrains Mono, and IBM Plex on identical Switchboard cards.',
	signin:
		'Test Passkey success, verification timeout, or no-passkey states from the controls above.',
	cli: 'Shown only when a CLI passes a resume token. Normal browser sign-in goes straight to Approvals.',
	oauth:
		'OAuth consent screen with granular scope toggles and optional agent recommendation banner.',
	firstrun:
		'First-run organization setup trims whitespace and opens Switchboard directly without forcing phone TOTP first.',
	stepup:
		'Passkey-first factor setup with 1Password-compatible TOTP QR, visible setup key, and 6-digit code input.',
	app: 'Signed-in shell with Request Bar, Approvals, Workspaces, Machines map, People, and Security.',
};

export function createInitialPrototypeState(): PrototypeState {
	return {
		flow: 'signin',
		fontPreset: 'inter',
		viewport: 'desktop',
		sidebarHidden: false,
		passkeySim: 'success',
		turnstileVisible: true,
		hasFactor: false,
		inboxMode: 'populated',
		showOAuthHint: true,
		factorTab: 'passkey',
		organizationName: 'staging',
		appRoute: 'approvals',
		activeView: null,
		approvalRequests: [
			{
				kind: 'providerApproval',
				requestId: 'apr-01a22c',
				workspaceId: 'ws-default',
				workspace: 'staging',
				originKind: 'machine_session',
				machineId: 'mac-studio-01',
				expiresLabel: 'Expires in 58m',
				status: 'waiting',
				offer: {
					title: 'Run pnpm build & publish preview bundle',
					description: 'Claude Code on mac-studio-01 wants to execute a workspace build script.',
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
							label: 'Allow for 10 min',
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
							label: 'Adapter-scoped allow',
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
				workspace: 'staging',
				originKind: 'switchboard_bot',
				machineId: null,
				expiresLabel: 'Expires in 29m',
				status: 'waiting',
				offer: {
					prompt: 'Confirm staging release options before running smoke verification',
					fields: [
						{
							kind: 'text',
							fieldId: 1,
							label: 'Release note',
							description: 'Short note recorded on the staging release audit entry.',
							required: true,
						},
						{
							kind: 'boolean',
							fieldId: 2,
							label: 'Run smoke tests immediately',
							description: 'Executes the read-only staging smoke probe after deployment.',
							required: true,
						},
						{
							kind: 'singleChoice',
							fieldId: 3,
							label: 'Rollout target',
							description: 'Select which staging lane should receive this build.',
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
				kind: 'unprovenCall',
				requestId: 'cal-01a22d',
				workspaceId: 'ws-default',
				workspace: 'staging',
				originKind: 'machine_session',
				machineId: 'mac-studio-01',
				expiresLabel: 'Expires in 54m',
				status: 'waiting',
				offer: {
					operation: {
						kind: 'startSession',
						agentProgram: 'claude',
						workingFolder: '~/code/projects/switchboard-public',
						mode: 'default',
						workFolders: ['~/code/projects/switchboard-public'],
					},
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
					description: 'Expired request locked in terminal state.',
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
		deviceApproval: {
			id: 'dev-wxyz',
			userCode: 'WXYZ-4829',
			machineLabel: 'Sunbook-Pro-M4.local',
			status: 'waiting',
			selectedWorkspaceId: 'ws-default',
		},
		workspaces: [
			{
				id: 'ws-default',
				name: 'default-test',
				description: 'Primary staging workspace for Switchboard CLI runs',
				status: 'active',
			},
			{
				id: 'ws-prod',
				name: 'production-ops',
				description: 'Protected production approvals and fleet coordination',
				status: 'active',
			},
		],
		audit: [
			{
				id: '01a22bff-012b',
				when: '2m ago',
				actor: 'shravan',
				change: 'Workspace created',
				target: 'default-test',
			},
			{
				id: '01a22b91-8c04',
				when: '14m ago',
				actor: 'shravan',
				change: 'Machine enrolled',
				target: 'mac-studio-01',
			},
			{
				id: 'pk_01a22a40',
				when: '1h ago',
				actor: 'shravan',
				change: 'Passkey added',
				target: '1Password (MacBook Pro)',
			},
		],
		machines: [
			{
				id: 'mac-studio-01',
				enrollmentId: 'enr-01a22b91',
				label: 'Mac Studio M2 Ultra',
				state: 'connected',
				workspaces: ['default-test', 'production-ops'],
				pendingCount: 1,
			},
			{
				id: 'mbp-m4-work',
				enrollmentId: 'enr-01a22a12',
				label: 'Sunbook-Pro-M4.local',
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
