import type {
	OrganizationAdminCallOutcome,
	OrganizationAdminLink,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type { McpPersonOp, McpPersonReply } from '#sign-in-core/person-link/mcp-person-wire';
import type { McpToolApproval } from '#sign-in-core/person-link/mcp-tool-approval-wire';

/**
 * A person's Switchboard Tool Portal approvals over the person link: list, read, read the
 * arguments part by part, and decide. Central asks for no second factor here.
 */

type ApprovalOperation<Operation extends McpPersonOp['operation']> = Omit<
	Extract<McpPersonOp, { operation: Operation }>,
	'operation'
>;
export type McpToolApprovalRefusal = Extract<
	McpPersonReply,
	{ result: 'refused' }
>['reason']['kind'];
export type McpToolArgumentsPart = Extract<
	Extract<McpPersonReply, { result: 'toolArguments' }>['arguments'],
	{ kind: 'part' }
>;

export type McpToolApprovalFailure =
	| { readonly kind: 'refused'; readonly reason: McpToolApprovalRefusal }
	| { readonly kind: 'unavailable' };

export type McpToolApprovalsListing =
	| {
			readonly kind: 'loaded';
			readonly approvals: readonly McpToolApproval[];
			/** Where the next page starts, or null when Central has no more. */
			readonly nextCursor: string | null;
	  }
	| McpToolApprovalFailure;

const pageLimit = 100;
const defaultMaxPages = 10;

function failureOf(
	outcome: Exclude<OrganizationAdminCallOutcome<'mcpPerson'>, { readonly kind: 'answered' }>,
): McpToolApprovalFailure {
	return outcome.kind === 'link-refused' && outcome.reason.kind === 'notPermitted'
		? { kind: 'refused', reason: 'notPermitted' }
		: { kind: 'unavailable' };
}

/**
 * Newest first. `waiting` reads only what waits; `all` reads the whole history each time, so only a
 * person who asked for decided approvals may cause it.
 */
export async function listMcpToolApprovals(
	link: OrganizationAdminLink,
	input: Pick<ApprovalOperation<'listMcpToolApprovals'>, 'filter' | 'cursor' | 'workspaceId'>,
	maxPages: number = defaultMaxPages,
): Promise<McpToolApprovalsListing> {
	const { filter, workspaceId = null } = input;
	const approvals = new Map<string, McpToolApproval>();
	let cursor = input.cursor ?? null;
	async function readPage(page: number): Promise<McpToolApprovalsListing> {
		const outcome = await link.sendOnce({
			call: 'mcpPerson',
			body: { operation: 'listMcpToolApprovals', workspaceId, filter, cursor, limit: pageLimit },
		});
		if (outcome.kind !== 'answered') return failureOf(outcome);
		const reply = outcome.answer;
		if (reply.result === 'refused') return { kind: 'refused', reason: reply.reason.kind };
		if (reply.result !== 'approvals') return { kind: 'unavailable' };
		for (const approval of reply.approvals) approvals.set(approval.approvalId, approval);
		// The IDs fall from page to page. A cursor that does not would read the same page forever.
		if (reply.next !== null && cursor !== null && reply.next >= cursor)
			return { kind: 'unavailable' };
		cursor = reply.next;
		return cursor === null || page >= maxPages
			? { kind: 'loaded', approvals: [...approvals.values()], nextCursor: cursor }
			: readPage(page + 1);
	}
	return readPage(1);
}

export type McpToolApprovalRead =
	| { readonly kind: 'approval'; readonly approval: McpToolApproval }
	| McpToolApprovalFailure;

export async function readMcpToolApproval(
	link: OrganizationAdminLink,
	input: ApprovalOperation<'readMcpToolApproval'>,
): Promise<McpToolApprovalRead> {
	const outcome = await link.sendOnce({
		call: 'mcpPerson',
		body: { operation: 'readMcpToolApproval', approvalId: input.approvalId },
	});
	if (outcome.kind !== 'answered') return failureOf(outcome);
	const reply = outcome.answer;
	if (reply.result === 'refused') return { kind: 'refused', reason: reply.reason.kind };
	return reply.result === 'approval' && reply.approval.approvalId === input.approvalId
		? { kind: 'approval', approval: reply.approval }
		: { kind: 'unavailable' };
}

/** One part of the arguments. `fromByte` is 0 or the `nextByte` of the part before, unchanged. */
export async function readMcpToolArgumentsPart(
	link: OrganizationAdminLink,
	input: ApprovalOperation<'readMcpToolArguments'>,
	shouldContinue?: () => boolean,
): Promise<McpToolArgumentsPart | { readonly kind: 'expired' } | McpToolApprovalFailure> {
	const outcome = await link.sendOnce(
		{
			call: 'mcpPerson',
			body: {
				operation: 'readMcpToolArguments',
				approvalId: input.approvalId,
				fromByte: input.fromByte,
			},
		},
		shouldContinue,
	);
	if (outcome.kind !== 'answered') return failureOf(outcome);
	const reply = outcome.answer;
	if (reply.result === 'refused') return { kind: 'refused', reason: reply.reason.kind };
	return reply.result === 'toolArguments' ? reply.arguments : { kind: 'unavailable' };
}

export type McpToolApprovalDecisionOutcome =
	| { readonly kind: 'decided'; readonly approval: McpToolApproval }
	| McpToolApprovalFailure;

/**
 * One decision. The link keeps its operation ID until Central answers, so the same decision after
 * no answer is one decision at Central.
 */
export async function decideMcpToolApproval(
	link: OrganizationAdminLink,
	input: ApprovalOperation<'decideMcpToolApproval'>,
): Promise<McpToolApprovalDecisionOutcome> {
	const outcome = await link.sendOnce({
		call: 'mcpPerson',
		body: { operation: 'decideMcpToolApproval', ...input },
	});
	if (outcome.kind !== 'answered') return failureOf(outcome);
	const reply = outcome.answer;
	if (reply.result === 'refused') return { kind: 'refused', reason: reply.reason.kind };
	return reply.result === 'approval' &&
		reply.approval.approvalId === input.approvalId &&
		reply.approval.state !== 'pending'
		? { kind: 'decided', approval: reply.approval }
		: { kind: 'unavailable' };
}
