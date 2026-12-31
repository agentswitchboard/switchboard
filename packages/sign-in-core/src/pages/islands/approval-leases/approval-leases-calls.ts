import type { ApprovalLeaseRecord } from '@agent-collaboration/switchboard-auth-ui/approval-workbench';

import type {
	ApprovalLeaseTarget,
	ApprovalLeaseDurationPreset,
	WireApprovalLeaseView,
	GrantApprovalLeaseReply,
	RevokeApprovalLeaseReply,
} from '#sign-in-core/person-link/person-link-calls';

import type { OrganizationAdminLink } from '../organization-admin-calls';
import {
	maxPersonApprovalPages,
	declineSecondFactor,
	personApprovalsFailureOf,
	type PersonApprovalsFailure,
} from '../person-approval-lists';

type LeaseListing =
	| {
			readonly kind: 'loaded';
			readonly leases: readonly WireApprovalLeaseView[];
			readonly hasMore: boolean;
	  }
	| PersonApprovalsFailure;

export function isCurrentLease(lease: WireApprovalLeaseView): boolean {
	return lease.state === 'active' || lease.state === 'pendingActivation';
}

// Central returns the oldest IDs first. A bounded mixed listing can hide every current pass.
export async function loadApprovalLeases(props: {
	readonly link: OrganizationAdminLink;
	readonly workspaceId?: string;
	readonly includeEnded: boolean;
}): Promise<LeaseListing> {
	const leases = new Map<string, WireApprovalLeaseView>();
	async function readPages(includeEnded: boolean): Promise<LeaseListing> {
		const cursors = new Set<string>();
		async function loadPage(cursor?: string): Promise<LeaseListing> {
			const result = await props.link.call(
				{
					call: 'listApprovalLeases',
					body: {
						includeEnded,
						limit: 50,
						...(props.workspaceId ? { workspaceId: props.workspaceId } : {}),
						...(cursor ? { cursor } : {}),
					},
				},
				declineSecondFactor,
			);
			if (result.kind !== 'answered') return personApprovalsFailureOf(result);
			for (const lease of result.answer.items) {
				if (!leases.has(lease.approvalGrantLeaseId)) leases.set(lease.approvalGrantLeaseId, lease);
			}
			const { next } = result.answer;
			if (next === null) return { kind: 'loaded', leases: [...leases.values()], hasMore: false };
			if (includeEnded && (cursors.size + 1 >= maxPersonApprovalPages || cursors.has(next)))
				return { kind: 'loaded', leases: [...leases.values()], hasMore: true };
			if (cursors.has(next)) return { kind: 'unavailable' };
			cursors.add(next);
			return loadPage(next);
		}
		return loadPage();
	}
	const active = await readPages(false);
	if (active.kind !== 'loaded' || !props.includeEnded) return active;
	return readPages(true);
}

type GrantOutcome = GrantApprovalLeaseReply | PersonApprovalsFailure;
type RevokeOutcome = RevokeApprovalLeaseReply | PersonApprovalsFailure;
export async function submitGrantApprovalLease({
	link,
	target,
	durationPreset,
	operationId,
}: {
	readonly link: OrganizationAdminLink;
	readonly target: ApprovalLeaseTarget;
	readonly durationPreset: ApprovalLeaseDurationPreset;
	readonly operationId: string;
}): Promise<GrantOutcome> {
	const result = await link.call(
		{ call: 'grantApprovalLease', body: { target, durationPreset, operationId } },
		declineSecondFactor,
	);
	return result.kind === 'answered' ? result.answer : personApprovalsFailureOf(result);
}
export async function submitRevokeApprovalLease({
	link,
	approvalGrantLeaseId,
	operationId,
}: {
	readonly link: OrganizationAdminLink;
	readonly approvalGrantLeaseId: string;
	readonly operationId: string;
}): Promise<RevokeOutcome> {
	const result = await link.call(
		{ call: 'revokeApprovalLease', body: { approvalGrantLeaseId, operationId } },
		declineSecondFactor,
	);
	return result.kind === 'answered' ? result.answer : personApprovalsFailureOf(result);
}

const commonFailures = {
	notPermitted: 'You do not have permission to change timed passes.',
	'not-permitted': 'You do not have permission to change timed passes.',
	operationConflict: 'This operation conflicts with an earlier request. Refresh and try again.',
	unavailable: 'The change could not be confirmed. Refresh to check your passes.',
} as const;
export const endedGrantWords =
	'A previous pass for this request already ended. Start a new pass if needed.';
const grantWords = {
	...commonFailures,
	granted: 'Timed pass granted.',
	activeLeaseExists: 'A pass already exists for this target.',
	targetNotEligible: 'This workspace or session is not eligible for a timed pass.',
} satisfies Record<GrantOutcome['kind'], string>;
const revokeWords = {
	...commonFailures,
	revoked: 'Timed pass revoked.',
	alreadyEnded: 'This pass has already ended.',
	notVisible: 'This pass is no longer visible.',
} satisfies Record<RevokeOutcome['kind'], string>;
export function grantLeaseOutcomeWords(result: GrantOutcome): string {
	if (result.kind === 'granted' && !isCurrentLease(result.lease)) return endedGrantWords;
	return grantWords[result.kind];
}
export function revokeLeaseOutcomeWords(result: RevokeOutcome): string {
	return revokeWords[result.kind];
}

const durationStorageKey = 'sb:approval-lease-duration-preset:v1';
export function readPreferredLeaseDuration(
	storage: Pick<Storage, 'getItem'> | null,
): ApprovalLeaseDurationPreset {
	try {
		const value = storage?.getItem(durationStorageKey);
		return value === '8h' || value === '24h' ? value : '1h';
	} catch {
		return '1h';
	}
}
export function savePreferredLeaseDuration(
	storage: Pick<Storage, 'setItem'> | null,
	preset: ApprovalLeaseDurationPreset,
): void {
	try {
		storage?.setItem(durationStorageKey, preset);
	} catch {
		// The current selection still applies when the browser blocks storage.
	}
}
export function formatLeaseRemaining(hardExpiresAt: string, nowMs: number): string {
	const remaining = Date.parse(hardExpiresAt) - nowMs;
	if (!(remaining > 0)) return 'Deadline passed';
	return remaining >= 3600000
		? String(Math.floor(remaining / 3600000)) + 'h left'
		: String(Math.ceil(remaining / 60000)) + 'm left';
}
export function mapWireApprovalLeaseToRecord(
	lease: WireApprovalLeaseView,
	workspaceNames: ReadonlyMap<string, string>,
	nowMs: number,
): ApprovalLeaseRecord {
	const { approvalGrantLeaseId, target, durationPreset, state, endedReason, hardExpiresAt } = lease;
	return {
		approvalGrantLeaseId,
		target,
		durationPreset,
		state,
		endedReason,
		workspaceName: workspaceNames.get(target.workspaceId) ?? target.workspaceId,
		remaining: formatLeaseRemaining(hardExpiresAt, nowMs),
	};
}
