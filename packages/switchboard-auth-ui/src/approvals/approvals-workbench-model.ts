import { formatShortId } from '../admin/format-short-id';
import type { ComposerApprovalSummaryItem } from '../registry/switchboard-registry';
import { HARNESS_DISPLAY_LABELS as harnessLabels } from '../shared/harness-labels';
import { approvalOutcomeLabel } from './approval-card-details';
import type { ApprovalRequestRecord } from './approval-schema';
import type { PendingMachineLoginRow } from './device-approval-cards';
import { buildDeviceCodeHref } from './device-code-href';
import type { ExternalApprovalCardRecord } from './m2-approvals-inbox-view';
import { formatSessionMode } from './session-action-approval-card';
import type { SessionActionApprovalCardRecord } from './session-action-approval-schema';
import type { SessionJoinApprovalRecord } from './session-join-approval-schema';

export type ApprovalsViewMode = 'all' | 'focus';
export interface ApprovalsQueueFilters {
	readonly query: string;
	readonly kind: string;
	readonly machine: string;
	readonly workspace: string;
}
export const emptyApprovalsQueueFilters: ApprovalsQueueFilters = {
	query: '',
	kind: '',
	machine: '',
	workspace: '',
};
export interface ApprovalWorkbenchWorkspace {
	readonly id: string;
	readonly name: string;
}
export interface ApprovalWorkbenchRelatedThread {
	readonly threadId: string;
	readonly title: string;
	readonly onOpen: () => void;
}

type ApprovalSource =
	| { readonly kind: 'sessionAction'; readonly request: SessionActionApprovalCardRecord }
	| { readonly kind: 'sessionJoin'; readonly request: SessionJoinApprovalRecord }
	| {
			readonly kind: 'providerApproval';
			readonly request: Extract<ApprovalRequestRecord, { kind: 'providerApproval' }>;
	  }
	| {
			readonly kind: 'providerQuestion';
			readonly request: Extract<ApprovalRequestRecord, { kind: 'providerQuestion' }>;
	  }
	| { readonly kind: 'external'; readonly request: ExternalApprovalCardRecord }
	| {
			readonly kind: 'machineLogin';
			readonly request: PendingMachineLoginRow;
			readonly status: 'waiting';
	  };

interface ApprovalSummary {
	readonly label: string;
	readonly question: string;
	readonly requester: string | null;
	readonly sessionId: string | null;
	readonly harness: string | null;
	readonly machineId: string | null;
	readonly machineLabel: string | null;
	readonly workspaces: readonly ApprovalWorkbenchWorkspace[];
	readonly searchTerms: readonly string[];
}

export type ApprovalWorkbenchItem = ApprovalSource &
	ApprovalSummary & {
		readonly requestId: string;
		readonly status: Exclude<ApprovalSource, { kind: 'machineLogin' }>['request']['status'];
		readonly expiresLabel: string;
		readonly outcomeLabel: string;
		readonly remainingMinutes: number | null;
		readonly urgent: boolean;
		readonly searchText: string;
	};

export interface ApprovalWorkbenchSources {
	readonly machineLabels?: ReadonlyMap<string, string>;
	readonly requests?: readonly ApprovalRequestRecord[];
	readonly sessionActions?: readonly SessionActionApprovalCardRecord[];
	readonly sessionJoins?: readonly SessionJoinApprovalRecord[];
	readonly externalRequests?: readonly ExternalApprovalCardRecord[];
	readonly pendingLogins?: readonly PendingMachineLoginRow[];
	readonly focusedRequestId?: string;
	readonly deadlineMsByRequestId?: ReadonlyMap<string, number>;
	readonly nowMs?: number;
}

function workspaceList(
	id: string | undefined,
	name: string | undefined,
): readonly ApprovalWorkbenchWorkspace[] {
	const key = id ?? name;
	return key ? [{ id: key, name: name ?? key }] : [];
}

function summarize(
	source: ApprovalSource,
	machineLabels: ApprovalWorkbenchSources['machineLabels'],
): ApprovalSummary {
	function resolveLabel(
		machineId: string | null | undefined,
		fallback: string | null,
	): string | null {
		return machineId ? (machineLabels?.get(machineId) ?? fallback) : fallback;
	}
	const unknown = {
		sessionId: null,
		harness: null,
		machineId: null,
		machineLabel: null,
		searchTerms: [],
	};
	switch (source.kind) {
		case 'sessionAction': {
			const { subject, machineId, machineLabel, workspaceId, workspace } = source.request;
			const common = {
				...unknown,
				machineId: machineId ?? null,
				machineLabel: resolveLabel(machineId, machineLabel),
				workspaces: workspaceList(workspaceId, workspace),
			};
			if (subject.kind === 'sessionAdmission')
				return {
					...common,
					label: 'Session admission',
					question: 'Admit local chat session to workspace?',
					sessionId: subject.agentSessionId,
					requester: formatShortId(subject.agentSessionId) || 'Local session',
					harness: harnessLabels[subject.harness],
				};
			const { target, requestedBySessionId } = subject;
			return {
				...common,
				label: 'Full access',
				harness: target.harness ? harnessLabels[target.harness] : null,
				question:
					target.kind === 'createSession'
						? 'Allow full access for new session?'
						: 'Elevate running session to full access?',
				sessionId: requestedBySessionId,
				requester: requestedBySessionId ? formatShortId(requestedBySessionId) : 'Machine session',
				searchTerms: [
					subject.note ?? '',
					target.profileLabel ?? '',
					target.cwd ?? '',
					target.yoloModeLabel ?? '',
					target.mode,
					formatSessionMode(target.mode),
					...(target.kind === 'createSession'
						? [target.endpointId, target.operationId]
						: [target.agentSessionId, target.centralSessionId]),
				],
			};
		}
		case 'sessionJoin': {
			const { sessionId, harness, machineLabel, workspaceId, workspaceName } = source.request;
			return {
				...unknown,
				label: 'CLI session',
				question: 'Allow direct CLI session to join workspace?',
				requester: sessionId,
				sessionId,
				harness,
				machineLabel,
				workspaces: workspaceList(workspaceId, workspaceName),
			};
		}
		case 'providerApproval':
		case 'providerQuestion': {
			const request = source.request;
			const bot = request.originKind === 'switchboard_bot';
			return {
				...unknown,
				label: request.kind === 'providerApproval' ? 'Tool approval' : 'Question',
				question: request.kind === 'providerApproval' ? request.offer.title : request.offer.prompt,
				sessionId: request.sessionId ?? null,
				requester: bot
					? 'Switchboard bot'
					: request.originKind === 'machine_session'
						? 'Machine session'
						: (request.sessionId ?? null),
				harness: bot ? 'Switchboard' : null,
				machineId: request.machineId ?? null,
				machineLabel: resolveLabel(request.machineId, request.machineId ?? null),
				workspaces: workspaceList(request.workspaceId, request.workspace),
				searchTerms:
					request.kind === 'providerApproval'
						? [request.offer.subject ?? '', request.offer.description ?? '']
						: [],
			};
		}
		case 'machineLogin':
			return {
				...unknown,
				label: 'Machine login',
				requester: 'Machine login',
				question: 'Check the code on your machine',
				harness: 'CLI',
				machineLabel: source.request.machineLabel,
				workspaces: [],
			};
		case 'external':
			return {
				...unknown,
				label: source.request.originKind,
				requester: source.request.originKind,
				question: source.request.requestId,
				workspaces: workspaceList(undefined, source.request.workspace),
			};
		default:
			return source satisfies never;
	}
}

export function remainingApprovalMinutes(label: string): number | null {
	const value = label.replace(/^Expires in /u, '');
	if (value === 'Deadline passed') return 0;
	if (value === '>90d' || value === 'over 90 days') return 91 * 1440;
	const match = /^(\d+)([smhd])$/u.exec(value);
	if (!match) return null;
	const amount = Number(match[1]);
	switch (match[2] ?? '') {
		case 's':
			return 0;
		case 'm':
			return amount;
		case 'h':
			return amount * 60;
		case 'd':
			return amount * 1440;
		default:
			return null;
	}
}

function externalOutcomeLabel(status: ExternalApprovalCardRecord['status']): string {
	if (status === 'timedOut') return 'Timed out';
	return status.charAt(0).toUpperCase() + status.slice(1);
}

function projectItem(
	source: ApprovalSource,
	inputs: ApprovalWorkbenchSources,
): ApprovalWorkbenchItem {
	const summary = summarize(source, inputs.machineLabels);
	const requestId =
		source.kind === 'machineLogin' ? source.request.userCode : source.request.requestId;
	const status = source.kind === 'machineLogin' ? source.status : source.request.status;
	const expiresLabel =
		source.kind === 'machineLogin' || source.kind === 'external' ? '' : source.request.expiresLabel;
	const deadline = inputs.deadlineMsByRequestId?.get(requestId);
	const remainingMinutes =
		deadline !== undefined && Number.isFinite(deadline) && inputs.nowMs !== undefined
			? (deadline - inputs.nowMs) / 60000
			: remainingApprovalMinutes(expiresLabel);
	const outcomeLabel =
		source.kind === 'machineLogin'
			? 'Waiting'
			: source.kind === 'external'
				? externalOutcomeLabel(source.request.status)
				: approvalOutcomeLabel(source.request);
	return {
		...(source.kind === 'machineLogin' ? source : { ...source, status }),
		...summary,
		requestId,
		expiresLabel,
		outcomeLabel,
		remainingMinutes,
		urgent: status === 'waiting' && remainingMinutes !== null && remainingMinutes <= 8,
		searchText: [
			requestId,
			summary.label,
			summary.question,
			summary.requester,
			summary.harness,
			summary.machineId,
			summary.machineLabel,
			summary.sessionId,
			...summary.searchTerms,
			...summary.workspaces.flatMap(({ id, name }) => [id, name]),
		]
			.join(' ')
			.toLowerCase(),
	};
}

export function buildApprovalWorkbenchItems(
	inputs: ApprovalWorkbenchSources,
): readonly ApprovalWorkbenchItem[] {
	const sources: ApprovalSource[] = [
		...(inputs.sessionActions ?? []).map((request): ApprovalSource => ({
			kind: 'sessionAction',
			request,
		})),
		...(inputs.sessionJoins ?? []).map((request): ApprovalSource => ({
			kind: 'sessionJoin',
			request,
		})),
		...(inputs.requests ?? []).map((request): ApprovalSource =>
			request.kind === 'providerApproval'
				? { kind: 'providerApproval', request }
				: { kind: 'providerQuestion', request },
		),
		...(inputs.pendingLogins ?? []).map((request): ApprovalSource => ({
			kind: 'machineLogin',
			request,
			status: 'waiting',
		})),
		...(inputs.externalRequests ?? []).map((request): ApprovalSource => ({
			kind: 'external',
			request,
		})),
	];
	return sources
		.map((source) => projectItem(source, inputs))
		.toSorted((left, right) => {
			const pinned =
				Number(right.requestId === inputs.focusedRequestId) -
				Number(left.requestId === inputs.focusedRequestId);
			if (pinned !== 0) return pinned;
			if (left.status !== 'waiting' || right.status !== 'waiting')
				return Number(right.status === 'waiting') - Number(left.status === 'waiting');
			return (
				(left.remainingMinutes ?? Number.MAX_SAFE_INTEGER) -
				(right.remainingMinutes ?? Number.MAX_SAFE_INTEGER)
			);
		});
}

export function matchesApprovalWorkbenchFilters(
	item: ApprovalWorkbenchItem,
	filters: ApprovalsQueueFilters,
): boolean {
	return (
		(!filters.kind || filters.kind === item.label) &&
		(!filters.machine || filters.machine === (item.machineId ?? item.machineLabel)) &&
		(!filters.workspace || item.workspaces.some(({ id }) => id === filters.workspace)) &&
		item.searchText.includes(filters.query.trim().toLowerCase())
	);
}

const composerKinds = {
	machineLogin: 'machine-login',
	sessionAction: 'session-action',
	sessionJoin: 'session-join',
	providerApproval: 'provider-approval',
	providerQuestion: 'provider-question',
	external: 'external',
} satisfies Record<ApprovalWorkbenchItem['kind'], ComposerApprovalSummaryItem['kind']>;

/** Browser-local review targets. Device codes must never enter the public agent location. */
export function composerApprovalSummaryItems(
	items: readonly ApprovalWorkbenchItem[],
	deviceHref = '/device',
): readonly ComposerApprovalSummaryItem[] {
	const summaries: ComposerApprovalSummaryItem[] = [];
	for (const item of items) {
		if (item.status !== 'waiting') continue;
		const subtitle = [
			item.harness,
			item.machineLabel,
			item.workspaces.map((workspace) => workspace.name).join(', '),
		]
			.filter(Boolean)
			.join(' · ');
		summaries.push({
			id: item.requestId,
			kind: composerKinds[item.kind],
			title: item.kind === 'machineLogin' ? item.request.machineLabel : item.question,
			badgeLabel: item.label,
			workspaceIds: item.workspaces.map((workspace) => workspace.id),
			...(subtitle ? { subtitle } : {}),
			...(item.kind === 'machineLogin'
				? { href: buildDeviceCodeHref(deviceHref, item.requestId) }
				: {}),
		});
	}
	return summaries;
}
