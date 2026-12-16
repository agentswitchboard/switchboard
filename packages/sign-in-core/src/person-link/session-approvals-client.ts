import type {
	ConfirmSecondFactor,
	OrganizationAdminLink,
	OrganizationAdminCallOutcome,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type {
	PersonSessionApprovalOp,
	PersonSessionApprovalRefusal,
	PersonSessionApprovalReply,
	SessionActionApprovalRecord,
	SessionApprovalCursor,
} from '#sign-in-core/person-link/session-approvals-wire';

type SessionApprovalOperation<Operation extends PersonSessionApprovalOp['operation']> = Omit<
	Extract<PersonSessionApprovalOp, { operation: Operation }>,
	'operation'
>;

type SessionApprovalFailure =
	| { readonly kind: 'refused'; readonly reason: PersonSessionApprovalRefusal['kind'] }
	| { readonly kind: 'unavailable' };

export type SessionApprovalsListing =
	| ({
			readonly kind: 'loaded';
			readonly approvals: readonly SessionActionApprovalRecord[];
	  } & (
			| { readonly hasMore: false; readonly nextCursor: null }
			| { readonly hasMore: true; readonly nextCursor: SessionApprovalCursor }
	  ))
	| SessionApprovalFailure;

export type SessionApprovalDecisionOutcome =
	| { readonly kind: 'decided'; readonly approval: SessionActionApprovalRecord }
	| { readonly kind: 'not-confirmed' }
	| SessionApprovalFailure;

const pageLimit = 100;
const defaultMaxPages = 10;

export type SessionApprovalRead =
	| { readonly kind: 'approval'; readonly approval: SessionActionApprovalRecord }
	| { readonly kind: 'not-found' }
	| SessionApprovalFailure;

export async function readSessionApproval(
	link: OrganizationAdminLink,
	input: SessionApprovalOperation<'readSessionApproval'>,
): Promise<SessionApprovalRead> {
	const outcome = await link.sendOnce({
		call: 'personSessionApproval',
		body: { operation: 'readSessionApproval', approvalId: input.approvalId },
	});
	if (outcome.kind !== 'answered') {
		return outcome.kind === 'link-refused' && outcome.reason.kind === 'notPermitted'
			? { kind: 'refused', reason: 'notPermitted' }
			: { kind: 'unavailable' };
	}
	const reply = outcome.answer;
	if (reply.result === 'refused')
		return reply.reason.kind === 'approvalNotFound'
			? { kind: 'not-found' }
			: { kind: 'refused', reason: reply.reason.kind };
	return reply.result === 'approval' && reply.approval.approvalId === input.approvalId
		? { kind: 'approval', approval: reply.approval }
		: { kind: 'unavailable' };
}

export async function listMyMachineSessionApprovals(
	link: OrganizationAdminLink,
	filters: Pick<
		SessionApprovalOperation<'listMyMachineSessionApprovals'>,
		'workspaceId' | 'kind'
	> = {
		workspaceId: null,
		kind: null,
	},
	options: {
		readonly after?: SessionApprovalCursor | null;
		readonly maxPages?: number;
	} = {},
): Promise<SessionApprovalsListing> {
	const { maxPages = defaultMaxPages } = options;
	if (!Number.isSafeInteger(maxPages) || maxPages < 1) return { kind: 'unavailable' };
	let after = options.after ?? null;
	const approvals = new Map<string, SessionActionApprovalRecord>();
	let pages = 0;
	do {
		const outcome: OrganizationAdminCallOutcome<'personSessionApproval'> = await link.sendOnce({
			call: 'personSessionApproval',
			body: { operation: 'listMyMachineSessionApprovals', ...filters, after, limit: pageLimit },
		});
		if (outcome.kind !== 'answered') {
			return outcome.kind === 'link-refused' && outcome.reason.kind === 'notPermitted'
				? { kind: 'refused', reason: 'notPermitted' }
				: { kind: 'unavailable' };
		}
		const reply: PersonSessionApprovalReply = outcome.answer;
		if (reply.result === 'refused') return { kind: 'refused', reason: reply.reason.kind };
		if (reply.result !== 'page') return { kind: 'unavailable' };
		for (const approval of reply.approvals) approvals.set(approval.approvalId, approval);
		if (reply.next === null)
			return {
				kind: 'loaded',
				approvals: [...approvals.values()],
				hasMore: false,
				nextCursor: null,
			};
		if (
			after !== null &&
			(reply.next.ownerPersonId !== after.ownerPersonId ||
				reply.next.approvalId <= after.approvalId)
		) {
			return { kind: 'unavailable' };
		}
		after = reply.next;
		pages += 1;
	} while (pages < maxPages);
	return { kind: 'loaded', approvals: [...approvals.values()], hasMore: true, nextCursor: after };
}

/** A same-answer retry must supply the original operation ID. The link does so during step-up. */
export async function decideSessionApproval(
	link: OrganizationAdminLink,
	input: SessionApprovalOperation<'decideSessionApproval'>,
	confirmSecondFactor: ConfirmSecondFactor,
): Promise<SessionApprovalDecisionOutcome> {
	const outcome = await link.call(
		{
			call: 'personSessionApproval',
			body: { operation: 'decideSessionApproval', ...input },
		},
		confirmSecondFactor,
	);
	if (outcome.kind === 'not-confirmed') return outcome;
	if (outcome.kind !== 'answered') {
		return outcome.kind === 'link-refused' && outcome.reason.kind === 'notPermitted'
			? { kind: 'refused', reason: 'notPermitted' }
			: { kind: 'unavailable' };
	}
	const reply = outcome.answer;
	if (reply.result === 'refused') return { kind: 'refused', reason: reply.reason.kind };
	return reply.result === 'decided' &&
		reply.approval.approvalId === input.approvalId &&
		reply.approval.state !== 'pending'
		? { kind: 'decided', approval: reply.approval }
		: { kind: 'unavailable' };
}

/** A retry after an unanswered withdrawal uses the same caller-supplied operation ID. */
export async function withdrawSessionApproval(
	link: OrganizationAdminLink,
	input: SessionApprovalOperation<'withdrawSessionApproval'>,
): Promise<{ readonly kind: 'withdrawn'; readonly approvalId: string } | SessionApprovalFailure> {
	const outcome = await link.sendOnce({
		call: 'personSessionApproval',
		body: { operation: 'withdrawSessionApproval', ...input },
	});
	if (outcome.kind !== 'answered') {
		return outcome.kind === 'link-refused' && outcome.reason.kind === 'notPermitted'
			? { kind: 'refused', reason: 'notPermitted' }
			: { kind: 'unavailable' };
	}
	const reply = outcome.answer;
	if (reply.result === 'refused') return { kind: 'refused', reason: reply.reason.kind };
	return reply.result === 'withdrawn' && reply.approvalId === input.approvalId
		? { kind: 'withdrawn', approvalId: reply.approvalId }
		: { kind: 'unavailable' };
}
