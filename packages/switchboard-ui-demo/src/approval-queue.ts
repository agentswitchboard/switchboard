import type {
	ApprovalRequestRecord,
	SessionJoinApprovalRecord,
} from '@agent-collaboration/switchboard-auth-ui';
import {
	approvalOutcomeLabel,
	formatSessionMode,
} from '@agent-collaboration/switchboard-auth-ui/approvals';

import {
	DEMO_VIEWER,
	type DeviceApprovalFixture,
	type PrototypeApprovalRequest,
	type PrototypeState,
	type WorkspaceFixture,
} from './prototype-state';

type ApprovalSource =
	| {
			readonly kind: 'sessionAction';
			readonly request: PrototypeState['sessionActionApprovals'][number];
	  }
	| { readonly kind: 'sessionJoin'; readonly request: SessionJoinApprovalRecord }
	| {
			readonly kind: 'providerApproval';
			readonly request: Extract<ApprovalRequestRecord, { kind: 'providerApproval' }>;
	  }
	| {
			readonly kind: 'providerQuestion';
			readonly request: Extract<ApprovalRequestRecord, { kind: 'providerQuestion' }>;
	  }
	| {
			readonly kind: 'machineLogin';
			readonly request: DeviceApprovalFixture;
			readonly eligibleWorkspaces: readonly WorkspaceFixture[];
	  };

interface QueueWorkspace {
	readonly id: string;
	readonly name: string;
}

interface ApprovalSummary {
	readonly label: string;
	readonly question: string;
	readonly requester: string;
	readonly harness: string;
	readonly machine: string | null;
	readonly workspaces: readonly QueueWorkspace[];
	readonly searchTerms: readonly string[];
}

export type ApprovalQueueItem = ApprovalSource &
	ApprovalSummary & {
		readonly requestId: string;
		readonly status: ApprovalSource['request']['status'];
		readonly machineId: string | null;
		readonly machineLabel: string;
		readonly shortMachineLabel: string;
		readonly requestedLabel: string;
		readonly outcomeLabel: string;
		readonly outcomeDetail: string;
		readonly online: boolean;
		readonly expiresMin: number | null;
		readonly expiresLabel: string;
		readonly searchText: string;
	};

export interface QueueFilters {
	readonly query: string;
	readonly kind: string;
	readonly machine: string;
	readonly workspace: string;
}

export const emptyQueueFilters: QueueFilters = { query: '', kind: '', machine: '', workspace: '' };

export function unhandledApprovalSource(_source: never): never {
	throw new Error('Unhandled approval queue item');
}

function summarizeApproval(source: ApprovalSource): ApprovalSummary {
	switch (source.kind) {
		case 'sessionAction': {
			const { subject, workspaceId, workspace, machineLabel } = source.request;
			const shared = { workspaces: [{ id: workspaceId, name: workspace }], machine: machineLabel };
			if (subject.kind === 'sessionAdmission') {
				return {
					...shared,
					label: 'Session admission',
					question: 'Admit local chat session to workspace?',
					requester: 'release-lead',
					harness: subject.harness === 'codex' ? 'Codex' : subject.harness,
					searchTerms: [subject.agentSessionId],
				};
			}
			const { target } = subject;
			return {
				...shared,
				label: 'Full access',
				question:
					target.kind === 'createSession'
						? 'Allow full access for new session?'
						: 'Elevate running session to full access?',
				requester: 'ops-runner',
				harness: 'Claude Code',
				searchTerms: [
					subject.note ?? '',
					subject.requestedBySessionId ?? '',
					target.mode,
					formatSessionMode(target.mode),
					...(target.kind === 'createSession'
						? [target.endpointId, target.operationId]
						: [target.agentSessionId, target.centralSessionId]),
				],
			};
		}
		case 'sessionJoin': {
			const request = source.request;
			return {
				label: 'CLI session',
				question: 'Allow direct CLI session to join workspace?',
				requester: request.sessionId,
				harness: request.harness === 'codex' ? 'Codex' : request.harness,
				machine: request.machineLabel,
				workspaces: [{ id: request.workspaceId, name: request.workspaceName }],
				searchTerms: ['direct cli join'],
			};
		}
		case 'providerApproval':
		case 'providerQuestion': {
			const request = source.request;
			const bot = request.originKind === 'switchboard_bot';
			const provider = request.kind === 'providerApproval';
			return {
				label: provider ? 'Provider approval' : 'Provider question',
				question: provider ? request.offer.title : request.offer.prompt,
				requester: bot
					? 'Switchboard bot'
					: request.originKind === undefined
						? 'Workspace session'
						: 'Machine session',
				harness: bot
					? 'Switchboard'
					: provider && request.offer.description?.startsWith('Claude Code')
						? 'Claude Code'
						: 'Provider',
				machine: request.machineId ?? null,
				workspaces:
					request.workspaceId === undefined
						? []
						: [{ id: request.workspaceId, name: request.workspace }],
				searchTerms: provider ? [request.offer.description ?? '', request.offer.subject ?? ''] : [],
			};
		}
		case 'machineLogin':
			return {
				label: 'Machine login',
				question: 'Check the code on your machine',
				requester: 'Machine login',
				harness: 'CLI',
				machine: source.request.machineLabel,
				workspaces: source.eligibleWorkspaces.filter((workspace: WorkspaceFixture): boolean =>
					source.request.selectedWorkspaceIds.includes(workspace.id),
				),
				searchTerms: source.eligibleWorkspaces.map(
					(workspace: WorkspaceFixture): string => workspace.name,
				),
			};
		default:
			return unhandledApprovalSource(source);
	}
}

function requestedMinutesAgo(source: ApprovalSource): number {
	switch (source.kind) {
		case 'sessionAction':
			return source.request.subject.kind === 'sessionAdmission' ? 2 : 4;
		case 'sessionJoin':
			return 6;
		case 'providerApproval':
			return source.request.status === 'expired' ? 38 : 2;
		case 'providerQuestion':
			return 12;
		case 'machineLogin':
			return 2;
		default:
			return unhandledApprovalSource(source);
	}
}

function projectQueueItem(
	source: ApprovalSource,
	machines: PrototypeState['machines'],
): ApprovalQueueItem {
	const summary = summarizeApproval(source);
	const machine = machines.find(
		(candidate) => candidate.id === summary.machine || candidate.label === summary.machine,
	);
	const machineLabel = machine?.label ?? summary.machine ?? 'No machine';
	const requestId =
		source.kind === 'machineLogin' ? source.request.userCode : source.request.requestId;
	const expiresLabel = source.kind === 'machineLogin' ? '' : source.request.expiresLabel;
	const outcomeLabel = approvalOutcomeLabel(source.request);
	const confirmedMethod =
		source.kind === 'sessionAction' ? source.request.confirmedMethod : undefined;
	const outcomeDetail =
		outcomeLabel === 'Expired'
			? 'Expired · no decision'
			: outcomeLabel === 'Approved' && confirmedMethod !== undefined
				? `Approved · ${confirmedMethod}`
				: outcomeLabel;
	const shortMachineLabel = machine?.shortLabel ?? machineLabel;
	const minutes = /(\d+)m\b/u.exec(expiresLabel)?.[1];
	return {
		...source,
		...summary,
		requestId,
		status: source.request.status,
		machineId: machine?.id ?? summary.machine,
		machineLabel,
		shortMachineLabel,
		requestedLabel: `requested ${String(requestedMinutesAgo(source))}m ago`,
		outcomeLabel,
		outcomeDetail,
		online:
			machine?.state === 'connected' ||
			('originKind' in source.request && source.request.originKind === 'switchboard_bot'),
		expiresMin: minutes === undefined ? null : Number(minutes),
		expiresLabel,
		searchText: [
			requestId,
			summary.label,
			summary.question,
			summary.requester,
			summary.harness,
			machineLabel,
			shortMachineLabel,
			machine?.id,
			...summary.searchTerms,
			...summary.workspaces.flatMap(({ id, name }) => [id, name]),
		]
			.join(' ')
			.toLowerCase(),
	};
}

/** Project the demo records without changing the requests consumed by the decision cards. */
export function buildApprovalQueue(state: PrototypeState): readonly ApprovalQueueItem[] {
	const eligibleWorkspaces = state.workspaces.filter((workspace: WorkspaceFixture): boolean => {
		const membership = workspace.members.find((member) => member.personId === DEMO_VIEWER.personId);
		return membership?.role === 'workspace_manager' || membership?.role === 'workspace_operator';
	});
	const sources: ApprovalSource[] = [
		...state.sessionActionApprovals.map(
			(request: PrototypeState['sessionActionApprovals'][number]): ApprovalSource => ({
				kind: 'sessionAction',
				request,
			}),
		),
		{ kind: 'sessionJoin', request: state.sessionJoinApproval },
		...state.approvalRequests.map((request: PrototypeApprovalRequest): ApprovalSource =>
			request.kind === 'providerApproval'
				? { kind: 'providerApproval', request }
				: { kind: 'providerQuestion', request },
		),
		{ kind: 'machineLogin', request: state.deviceApproval, eligibleWorkspaces },
	];
	return sources
		.map((source: ApprovalSource): ApprovalQueueItem => projectQueueItem(source, state.machines))
		.toSorted(
			(left: ApprovalQueueItem, right: ApprovalQueueItem): number =>
				Number(left.status !== 'waiting') - Number(right.status !== 'waiting') ||
				(left.expiresMin ?? Number.MAX_SAFE_INTEGER) -
					(right.expiresMin ?? Number.MAX_SAFE_INTEGER),
		);
}

export function matchesQueueFilters(item: ApprovalQueueItem, filters: QueueFilters): boolean {
	return (
		(!filters.kind || item.label === filters.kind) &&
		(!filters.machine ||
			item.machineLabel === filters.machine ||
			item.machineId === filters.machine ||
			item.machine === filters.machine) &&
		(!filters.workspace || item.workspaces.some(({ id }) => id === filters.workspace)) &&
		item.searchText.includes(filters.query.trim().toLowerCase())
	);
}

/** Only the two session actions have the passkey confirmation the agent describes. */
export function approvalToPrepare(state: PrototypeState, prompt: string): string | null {
	const terms = prompt
		.toLowerCase()
		.split(/\s+/u)
		.filter(
			(word: string): boolean =>
				!['approve', 'admit', 'the', 'for', 'in', 'on', 'a', 'to', 'workspace'].includes(word),
		);
	if (terms.length === 0) return null;
	const matches = buildApprovalQueue(state).filter(
		(item: ApprovalQueueItem): boolean =>
			item.kind === 'sessionAction' &&
			item.status === 'waiting' &&
			terms.every((term: string): boolean => item.searchText.includes(term)),
	);
	return matches.length === 1 ? (matches[0]?.requestId ?? null) : null;
}
