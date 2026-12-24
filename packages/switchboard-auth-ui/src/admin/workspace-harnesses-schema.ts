import type {
	AccountHarnessKind,
	ExtensionProjectionState,
} from '../machines/machine-harnesses-schema';
export interface WorkspaceHarnessUsageSummary {
	workspaceId: string;
	earliestResetAtMs?: number | null;
	timeUntilEarliestResetMs?: number | null;
	floorProtectedProfiles?: number;
	totalProfiles: number;
	usableProfiles: number;
	blockedProfiles: number;
	creditsBlockedProfiles: number;
	harnesses: {
		harness: AccountHarnessKind;
		usableCount: number;
		totalCount: number;
		creditsBlockedCount: number;
	}[];
}
export type WorkspaceExtensionProjectionState = ExtensionProjectionState;
export interface WorkspaceExtensionSkill {
	name: string;
	description: string | null;
}
export interface WorkspaceExtensionProjection {
	machineId: string;
	harness?: AccountHarnessKind;
	machineLabel: string;
	state: WorkspaceExtensionProjectionState;
	revision: number;
	observedDigest: string | null;
	lastErrorCode: string | null;
}
export interface WorkspaceExtensionBundleView {
	workspaceId: string;
	workspaceName: string;
	revision: number;
	sha512Digest: string | null;
	skills: WorkspaceExtensionSkill[];
	projections: WorkspaceExtensionProjection[];
}
