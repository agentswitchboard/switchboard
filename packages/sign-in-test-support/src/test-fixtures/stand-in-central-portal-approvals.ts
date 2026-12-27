import type { PersonLinkCallAnswer, PersonLinkCallBody } from '@agent-collaboration/sign-in-core';

type McpPersonReply = PersonLinkCallAnswer<'mcpPerson'>;
export type PortalApproval = Extract<McpPersonReply, { result: 'approval' }>['approval'];

/** One Portal approval, and the arguments text Central keeps for it: null once it keeps none. */
export interface StandInPortalApproval {
	readonly approval: PortalApproval;
	readonly storedArguments: string | null;
}

export interface StandInPortalApprovals {
	/** The current approval, after any decision this stand-in saved. */
	readonly approval: (approvalId: string) => PortalApproval | undefined;
	/** Ends a waiting approval outside this page, as a caller that gives up does. */
	readonly withdraw: (approvalId: string) => void;
	/** Central's answer, or null for an operation this stand-in does not serve. */
	readonly answer: (
		body: PersonLinkCallBody<'mcpPerson'>,
		personId: string,
	) => McpPersonReply | null;
}

const centralPartBytes = 128 * 1024;

function refused(
	kind: Extract<McpPersonReply, { result: 'refused' }>['reason']['kind'],
): McpPersonReply {
	return { result: 'refused', reason: { kind } };
}

/** One part of the stored text from a UTF-8 byte position, ending at a character. */
function argumentsPart(stored: string, fromByte: number): McpPersonReply {
	const bytes = Buffer.from(stored, 'utf8');
	const startsCharacter = (index: number): boolean => ((bytes[index] ?? 0) & 0xc0) !== 0x80;
	if (fromByte >= bytes.length || !startsCharacter(fromByte)) return refused('invalidPosition');
	let end = Math.min(fromByte + centralPartBytes, bytes.length);
	while (end < bytes.length && !startsCharacter(end)) end -= 1;
	return {
		result: 'toolArguments',
		arguments: {
			kind: 'part',
			text: bytes.subarray(fromByte, end).toString('utf8'),
			fromByte,
			nextByte: end === bytes.length ? null : end,
			totalBytes: bytes.length,
		},
	};
}

/**
 * The approval operations of Central's `mcpPerson` call over approvals held in memory. It follows
 * Central's contract: newest first, `waiting` without ended rows, a personal approval only for its
 * owner, arguments in UTF-8 byte parts, and one kept answer per operation ID. Central's own
 * admission and policy rules are proven in its repository.
 */
export function createStandInPortalApprovals(props: {
	readonly approvals: readonly StandInPortalApproval[];
	/** Central's clock. A pending request past its deadline is no longer listed as waiting. */
	readonly now: string;
}): StandInPortalApprovals {
	const rows = new Map(props.approvals.map((row) => [row.approval.approvalId, row]));
	const keptAnswers = new Map<
		string,
		{ readonly request: string; readonly reply: McpPersonReply }
	>();

	function visible(approvalId: string, personId: string): StandInPortalApproval | McpPersonReply {
		const row = rows.get(approvalId);
		if (row === undefined) return refused('notFound');
		const owner = row.approval.requiredApproverPersonId;
		return owner === null || owner === personId ? row : refused('notPermitted');
	}

	return {
		approval: (approvalId) => rows.get(approvalId)?.approval,
		withdraw(approvalId): void {
			const row = rows.get(approvalId);
			if (row?.approval.state !== 'pending') throw new Error('Only a waiting approval ends');
			rows.set(approvalId, {
				...row,
				approval: { ...row.approval, state: 'withdrawn', resolutionReason: 'requesterWithdrew' },
			});
		},
		answer(body, personId): McpPersonReply | null {
			switch (body.operation) {
				case 'listMcpToolApprovals': {
					const listed = [...rows.values()]
						.map((row) => row.approval)
						.filter(
							({ approvalId, expiresAt, requiredApproverPersonId, state, workspaceId }) =>
								(requiredApproverPersonId === null || requiredApproverPersonId === personId) &&
								(body.filter === 'all' ||
									(state === 'pending' && Date.parse(expiresAt) > Date.parse(props.now))) &&
								(body.workspaceId ?? workspaceId) === workspaceId &&
								(typeof body.cursor !== 'string' || approvalId < body.cursor),
						)
						.toSorted((left, right) => (left.approvalId < right.approvalId ? 1 : -1));
					const page = listed.slice(0, Math.min(body.limit, 100));
					return {
						result: 'approvals',
						approvals: page,
						next: page.length < listed.length ? (page.at(-1)?.approvalId ?? null) : null,
					};
				}
				case 'readMcpToolApproval': {
					const row = visible(body.approvalId, personId);
					return 'result' in row ? row : { result: 'approval', approval: row.approval };
				}
				case 'readMcpToolArguments': {
					const row = visible(body.approvalId, personId);
					if ('result' in row) return row;
					return row.storedArguments === null
						? { result: 'toolArguments', arguments: { kind: 'expired' } }
						: argumentsPart(row.storedArguments, body.fromByte);
				}
				case 'decideMcpToolApproval': {
					const request = JSON.stringify([body.approvalId, body.decision]);
					const kept = keptAnswers.get(body.operationId);
					if (kept !== undefined)
						return kept.request === request ? kept.reply : refused('operationConflict');
					const row = visible(body.approvalId, personId);
					if ('result' in row) return row;
					if (row.approval.state !== 'pending') return refused('alreadyTerminal');
					const approval: PortalApproval = {
						...row.approval,
						state: body.decision === 'approve' ? 'approved' : 'declined',
						resolutionReason: body.decision === 'approve' ? 'managerApproved' : 'managerDeclined',
						decidedByPersonId: personId,
						decidedAt: props.now,
					};
					rows.set(body.approvalId, { ...row, approval });
					const reply: McpPersonReply = { result: 'approval', approval };
					keptAnswers.set(body.operationId, { request, reply });
					return reply;
				}
				case 'attachConnector':
				case 'bindPersonalAccount':
				case 'confirmPolicyProposal':
				case 'disconnectAccount':
				case 'listAccounts':
				case 'listConnectors':
				case 'previewPolicyChange':
				case 'readWorkspaceMcp':
				case 'registerConnector':
				case 'setAttachmentCeiling':
				case 'setAttachmentState':
				case 'setOwnerPersonalDefault':
				case 'setSubjectGrant':
				case 'startAccountConnect':
				case 'updateConnectorTools':
					return null;
				default:
					return body satisfies never;
			}
		},
	};
}
