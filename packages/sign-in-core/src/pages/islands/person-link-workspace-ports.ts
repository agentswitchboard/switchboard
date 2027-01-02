import type {
	OrganizationAdminCall,
	OrganizationAdminCallOutcome,
	OrganizationAdminLink,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	fullDirectoryKeyRange,
	type CallerMembershipEntry,
	type DirectoryKeyRange,
} from '#sign-in-core/pages/islands/workspace-members-view-model';
import type { PersonLinkCallAnswer } from '#sign-in-core/person-link/person-link-calls';
import type {
	CallerMembershipsOutcome,
	ShouldContinue,
	WorkspaceJoinRequestPort,
	WorkspaceMembershipPort,
	WorkspaceSendOutcome,
} from '#sign-in-core/person-link/workspace-membership-client';
import type {
	WorkspaceJoinRequestOp,
	WorkspaceJoinRequestReply,
	WorkspaceMembershipReply,
	WorkspaceMembershipRequest,
} from '#sign-in-core/person-link/workspace-membership-wire';

import {
	outcomeFromCheckedError,
	workspaceJoinRequest,
	workspaceMembership,
} from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';

/** The caller's own membership of each workspace the page's directory listing carried. */
export type ReadCallerMemberships = () => {
	readonly entries: readonly CallerMembershipEntry[];
	readonly coveredRange: DirectoryKeyRange;
};

/**
 * One send's outcome as the port answers it. A refusal by the link itself, like no answer, leaves
 * the same request safe to resend; a send no longer wanted before any frame went out is cancelled.
 */
function sendOutcomeOf<Name extends 'workspaceMembership' | 'workspaceJoinRequest'>(
	outcome: OrganizationAdminCallOutcome<Name>,
): WorkspaceSendOutcome<PersonLinkCallAnswer<Name>> {
	switch (outcome.kind) {
		case 'answered':
			return { kind: 'answered', reply: outcome.answer };
		case 'not-confirmed':
			return { kind: 'cancelled' };
		case 'link-refused':
		case 'signed-out':
		case 'unavailable':
			return { kind: 'unavailable' };
		default:
			return outcome satisfies never;
	}
}

/**
 * Migration 0028's workspace membership and join-request frames over the person's own link
 * (`workspaceMembership` and `workspaceJoinRequest`). Each send goes once: the clients own the
 * step-up and keep a lost reply's operation ID, and renew the link after a confirmed step-up.
 */
export interface PersonLinkWorkspacePorts {
	readonly confirmSecondFactor: () => Promise<boolean>;
	readonly membershipPort: WorkspaceMembershipPort;
	readonly joinRequestPort: WorkspaceJoinRequestPort;
}

export function createPersonLinkWorkspacePorts(props: {
	readonly link: OrganizationAdminLink;
	readonly store?: PersonLinkStore | null;
	readonly confirmSecondFactor?: (actionLabel?: string) => Promise<boolean>;
	/**
	 * The caller memberships the page's `listOrganizationWorkspaces` entries already carry; read
	 * there, never asked of central again. Absent, no membership is shown rather than one invented.
	 */
	readonly readCallerMemberships?: ReadCallerMemberships;
}): PersonLinkWorkspacePorts {
	const { link, readCallerMemberships } = props;
	// sendWithStepUp supplies the same request object for its one retry.
	// Pin that request's value only after confirmation, without retaining an abandoned sheet.
	const membershipRetries = new WeakMap<WorkspaceMembershipRequest, WorkspaceMembershipRequest>();
	const joinRetries = new WeakMap<WorkspaceJoinRequestOp, WorkspaceJoinRequestOp>();
	const challenges: { generation: number; actionLabel: string; retainRetry: () => void }[] = [];
	function capture<Request extends WorkspaceMembershipRequest | WorkspaceJoinRequestOp>(
		retries: WeakMap<Request, Request>,
		request: Request,
	): {
		readonly body: Request;
		readonly onGeneration: (generation: number) => void;
		readonly observe: (reply: WorkspaceMembershipReply | WorkspaceJoinRequestReply) => void;
	} {
		const retry = retries.get(request);
		retries.delete(request);
		const body = retry ?? structuredClone(request);
		let generation = 0;
		return {
			body,
			onGeneration: (value: number): void => {
				generation = value;
			},
			observe: (reply: WorkspaceMembershipReply | WorkspaceJoinRequestReply): void => {
				if (
					props.store &&
					!retry &&
					reply.result === 'refused' &&
					reply.reason.kind === 'secondFactorRequired'
				) {
					challenges.push({
						generation,
						actionLabel: body.operation,
						retainRetry: () => {
							retries.set(request, body);
						},
					});
				}
			},
		};
	}
	function renewAfterSecondFactor(): Promise<void> {
		// In the SPA requestStepUp already retired the captured generation in order.
		return props.store ? Promise.resolve() : link.renewLink();
	}
	function runSend<Name extends 'workspaceMembership' | 'workspaceJoinRequest'>(
		request: OrganizationAdminCall<Name>,
		bypassCache: boolean,
		shouldContinue: ShouldContinue | undefined,
		onGeneration: (generation: number) => void,
	): Promise<OrganizationAdminCallOutcome<Name>> {
		return props.store && bypassCache
			? props.store.checked
					.sendOnce(request, shouldContinue, onGeneration)
					.catch((error: unknown) => outcomeFromCheckedError(error, request.call))
			: link.sendOnce(request, shouldContinue, onGeneration);
	}
	return {
		confirmSecondFactor: async () => {
			const refused = challenges.shift();
			if (!props.confirmSecondFactor) return false;
			if (!props.store) return props.confirmSecondFactor();
			if (!refused) return false;
			const confirmed = await props.store.requestStepUp({
				generation: refused.generation,
				actionLabel: refused.actionLabel,
				confirm: props.confirmSecondFactor,
			});
			if (confirmed) refused.retainRetry();
			return confirmed;
		},
		membershipPort: {
			send: async (
				request: WorkspaceMembershipRequest,
				shouldContinue?: ShouldContinue,
			): Promise<WorkspaceSendOutcome<WorkspaceMembershipReply>> => {
				const attempt = capture(membershipRetries, request);
				// Use uncached checked reads for `listMembers` so a live workspaces refresh never
				// joins an older in-flight initial or load-more read for the same cursor.
				const result = await runSend(
					{ call: workspaceMembership, body: attempt.body },
					attempt.body.operation === 'listMembers',
					shouldContinue,
					attempt.onGeneration,
				);
				if (result.kind === 'answered') attempt.observe(result.answer);
				return sendOutcomeOf(result);
			},
			renewAfterSecondFactor,
			// The directory listing carries each caller membership: no call of its own is sent.
			listCallerMemberships: (): Promise<CallerMembershipsOutcome> =>
				Promise.resolve({
					kind: 'listed',
					...(readCallerMemberships?.() ?? { entries: [], coveredRange: fullDirectoryKeyRange }),
				}),
		},
		joinRequestPort: {
			send: async (
				request: WorkspaceJoinRequestOp,
				shouldContinue?: ShouldContinue,
			): Promise<WorkspaceSendOutcome<WorkspaceJoinRequestReply>> => {
				const attempt = capture(joinRetries, request);
				const result = await runSend(
					{ call: workspaceJoinRequest, body: attempt.body },
					attempt.body.operation === 'listWorkspaceJoinRequests',
					shouldContinue,
					attempt.onGeneration,
				);
				if (result.kind === 'answered') attempt.observe(result.answer);
				return sendOutcomeOf(result);
			},
			renewAfterSecondFactor,
		},
	};
}
