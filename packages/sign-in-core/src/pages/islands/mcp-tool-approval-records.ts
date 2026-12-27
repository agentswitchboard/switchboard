import type { PortalApprovalCardRecord } from '@agent-collaboration/switchboard-auth-ui/approval-workbench';

import type { McpToolApproval } from '#sign-in-core/person-link/mcp-tool-approval-wire';

import { formatApprovalDeadline } from './person-approvals-calls';

/** The signed-in person, as the page itself knows them. */
export interface ApprovalViewer {
	readonly personId: string;
	readonly displayName: string;
}

export interface McpToolApprovalNames {
	readonly machineLabels: ReadonlyMap<string, string>;
	readonly workspaceNames: ReadonlyMap<string, string>;
	readonly viewer?: ApprovalViewer | undefined;
}

/** IDs share their beginning, so their last four characters tell them apart. */
function idTail(id: string): string {
	return `…${id.slice(-4)}`;
}

type CallerFacts = Pick<
	PortalApprovalCardRecord,
	'caller' | 'sessionId' | 'machineId' | 'machineLabel'
>;

/** Who calls. A name that is not at hand becomes the end of its ID, never another request. */
function describeCaller(
	caller: McpToolApproval['caller'],
	{ machineLabels, viewer }: McpToolApprovalNames,
): CallerFacts {
	const noMachine = { sessionId: null, machineId: null, machineLabel: null };
	switch (caller.kind) {
		case 'machineSession': {
			const { centralSessionId, machineId } = caller;
			const machineLabel = machineLabels.get(machineId) ?? `Machine ${idTail(machineId)}`;
			return {
				caller: { label: `Agent ${idTail(centralSessionId)}`, detail: machineLabel },
				sessionId: centralSessionId,
				machineId,
				machineLabel,
			};
		}
		case 'personOauth':
			return {
				...noMachine,
				caller: {
					label:
						caller.personId === viewer?.personId
							? viewer.displayName
							: `Person ${idTail(caller.personId)}`,
					detail: null,
				},
			};
		case 'workspaceBot':
			return {
				...noMachine,
				caller: { label: 'Workspace bot', detail: `Bot ${idTail(caller.botId)}` },
			};
		default:
			return caller satisfies never;
	}
}

/**
 * What the page shows of one Portal approval. Central's `all` list still says `pending` for a
 * request whose time has passed, so the deadline decides here.
 */
export function mapMcpToolApprovalToRecord(
	approval: McpToolApproval,
	names: McpToolApprovalNames,
	nowMs: number,
): PortalApprovalCardRecord {
	const pending = approval.state === 'pending';
	const overdue = pending && Date.parse(approval.expiresAt) <= nowMs;
	return {
		kind: 'portalToolApproval',
		requestId: approval.approvalId,
		workspaceId: approval.workspaceId,
		workspace: names.workspaceNames.get(approval.workspaceId) ?? idTail(approval.workspaceId),
		...describeCaller(approval.caller, names),
		alias: approval.alias,
		account:
			approval.requiredApproverPersonId !== null
				? 'personal'
				: approval.accountId === null
					? 'workspace'
					: 'shared',
		toolName: approval.toolName,
		status: overdue ? 'expired' : approval.state === 'pending' ? 'waiting' : approval.state,
		expiresLabel: formatApprovalDeadline(approval.expiresAt, nowMs),
		decidedAt: approval.decidedAt,
	};
}
