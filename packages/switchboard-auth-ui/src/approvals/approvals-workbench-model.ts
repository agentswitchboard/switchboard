import { formatShortId } from '../admin/format-short-id';
import type { ComposerApprovalSummaryItem } from '../registry/switchboard-registry';
import type { ApprovalRequestRecord } from './approval-schema';
import { approvalOutcomeLabel, unknownApprovalWords } from './approval-status-presentation';
import type { PendingMachineLoginRow } from './device-approval-cards';
import { buildDeviceCodeHref } from './device-code-href';
import type { ExternalApprovalCardRecord } from './m2-approvals-inbox-view';
import type { PortalApprovalCardRecord } from './portal-approval-schema';
import type { SessionActionApprovalCardRecord } from './session-action-approval-schema';
import type { SessionJoinApprovalRecord } from './session-join-approval-schema';
import { formatSessionMode } from './session-mode-label';
import { passAttribution } from './timed-passes/approval-pass-attribution';
import { isBlankLiteralText, visibleLiteralText } from './visible-literal-text';

export type ApprovalsViewMode = 'all' | 'focus';
/** The one-tap type pills, named as the agent's `set-filter` action names them. */
export type ApprovalTypeFilter = 'all-types' | 'portal' | 'agent' | 'sessions' | 'machines';
export interface ApprovalsQueueFilters {
	readonly type: ApprovalTypeFilter;
	/** A machine's ID, or its label where only the label is known; empty is any machine. */
	readonly machine: string;
	readonly workspace: string;
}
export const emptyApprovalsQueueFilters: ApprovalsQueueFilters = {
	type: 'all-types',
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
	| { readonly kind: 'portalToolApproval'; readonly request: PortalApprovalCardRecord }
	| {
			readonly kind: 'providerApproval';
			readonly request: Extract<ApprovalRequestRecord, { kind: 'providerApproval' }>;
	  }
	| {
			readonly kind: 'providerToolRequest';
			readonly request: Extract<ApprovalRequestRecord, { kind: 'providerToolRequest' }>;
	  }
	| {
			readonly kind: 'providerQuestion';
			readonly request: Extract<ApprovalRequestRecord, { kind: 'providerQuestion' }>;
	  }
	| {
			readonly kind: 'unknownApproval';
			readonly request: Extract<ApprovalRequestRecord, { kind: 'unknownApproval' }>;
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
	readonly portalApprovals?: readonly PortalApprovalCardRecord[];
	readonly externalRequests?: readonly ExternalApprovalCardRecord[];
	readonly pendingLogins?: readonly PendingMachineLoginRow[];
	readonly focusedRequestId?: string;
	readonly deadlineMsByRequestId?: ReadonlyMap<string, number>;
	readonly nowMs?: number;
}

const harnessLabels = {
	codex: 'Codex',
	claude: 'Claude Code',
	cursor: 'Cursor',
	antigravity: 'Antigravity',
};

function workspaceList(
	id: string | undefined,
	name: string | undefined,
): readonly ApprovalWorkbenchWorkspace[] {
	const key = id ?? name;
	return key ? [{ id: key, name: name ?? key }] : [];
}

const maxQueueLineCharacters = 200;

/** The first characters of a text for one queue row; its card shows all of it. */
function queueLine(text: string): string {
	const characters = Array.from(text.slice(0, 2 * maxQueueLineCharacters + 2));
	return visibleLiteralText(
		characters.length <= maxQueueLineCharacters
			? text
			: `${characters.slice(0, maxQueueLineCharacters - 1).join('')}…`,
	);
}

/**
 * What one agent request asks, in a line, and what `⌘K` may find it by. A tool request is found by
 * its title, tool and kind only: its input, changes and texts stay on its card.
 */
function describeAgentRequest(
	request: ApprovalRequestRecord,
): Pick<ApprovalSummary, 'label' | 'question' | 'searchTerms'> {
	switch (request.kind) {
		case 'providerApproval':
			return {
				label: 'Tool approval',
				question: visibleLiteralText(request.offer.title),
				searchTerms: [request.offer.subject ?? '', request.offer.description ?? ''],
			};
		case 'providerToolRequest': {
			const { kind, title, tool } = request.offer;
			const line = [title, tool ?? ''].find((text) => !isBlankLiteralText(text));
			return {
				label: 'Tool request',
				question: queueLine(line ?? 'Untitled tool request'),
				searchTerms: [title, tool ?? '', kind],
			};
		}
		case 'providerQuestion':
			return {
				label: 'Question',
				question: visibleLiteralText(request.offer.prompt),
				searchTerms: [],
			};
		case 'unknownApproval':
			return {
				label: 'Unsupported request',
				question: unknownApprovalWords,
				searchTerms: [request.rawKind],
			};
		default:
			return request satisfies never;
	}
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
				question:
					target.kind === 'createSession'
						? 'Allow full access for new session?'
						: 'Elevate running session to full access?',
				sessionId: requestedBySessionId,
				requester: requestedBySessionId ? formatShortId(requestedBySessionId) : 'Machine session',
				searchTerms: [
					subject.note ?? '',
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
		case 'providerToolRequest':
		case 'providerQuestion':
		case 'unknownApproval': {
			const request = source.request;
			const bot = request.originKind === 'switchboard_bot';
			return {
				...unknown,
				...describeAgentRequest(request),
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
			};
		}
		case 'portalToolApproval': {
			const { request } = source;
			// Who asks, for which account and tool. The arguments are not here, so nothing that reads
			// these items can pass them on.
			return {
				...unknown,
				label: 'Portal',
				question: `${request.alias} / ${visibleLiteralText(request.toolName)}`,
				requester: request.caller.label,
				sessionId: request.sessionId,
				machineId: request.machineId,
				machineLabel: request.machineLabel,
				workspaces: workspaceList(request.workspaceId, request.workspace),
				searchTerms: [
					request.alias,
					request.toolName,
					request.caller.detail ?? '',
					'portal',
					'switchboard tool portal',
				],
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
	const attribution =
		source.kind === 'providerApproval' || source.kind === 'providerToolRequest'
			? passAttribution(source.request)
			: undefined;
	const outcomeLabel =
		source.kind === 'machineLogin'
			? 'Waiting'
			: source.kind === 'external'
				? externalOutcomeLabel(source.request.status)
				: (attribution ?? approvalOutcomeLabel(source.request));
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

function agentRequestSource(request: ApprovalRequestRecord): ApprovalSource {
	switch (request.kind) {
		case 'providerApproval':
			return { kind: 'providerApproval', request };
		case 'providerToolRequest':
			return { kind: 'providerToolRequest', request };
		case 'providerQuestion':
			return { kind: 'providerQuestion', request };
		case 'unknownApproval':
			return { kind: 'unknownApproval', request };
		default:
			return request satisfies never;
	}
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
		...(inputs.portalApprovals ?? []).map((request): ApprovalSource => ({
			kind: 'portalToolApproval',
			request,
		})),
		...(inputs.requests ?? []).map(agentRequestSource),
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

/** Every approval kind belongs to exactly one type pill, so none shows under All alone. */
const typeByKind = {
	providerApproval: 'agent',
	providerToolRequest: 'agent',
	unknownApproval: 'agent',
	providerQuestion: 'agent',
	external: 'agent',
	sessionAction: 'sessions',
	sessionJoin: 'sessions',
	portalToolApproval: 'portal',
	machineLogin: 'machines',
} as const satisfies Record<
	ApprovalWorkbenchItem['kind'],
	Exclude<ApprovalTypeFilter, 'all-types'>
>;

export interface ApprovalMachineOption {
	readonly value: string;
	readonly label: string;
}

/** Each machine once. A machine login knows only a label, so it joins the machine of that label. */
export function approvalMachineOptions(
	items: readonly ApprovalWorkbenchItem[],
): readonly ApprovalMachineOption[] {
	const machines = new Map<string, ApprovalMachineOption>();
	for (const { machineId, machineLabel } of items)
		if (machineId !== null)
			machines.set(machineId, { value: machineId, label: machineLabel ?? machineId });
	const labels = new Set(Array.from(machines.values(), (machine) => machine.label));
	for (const { machineId, machineLabel } of items) {
		if (machineId !== null || machineLabel === null || labels.has(machineLabel)) continue;
		labels.add(machineLabel);
		machines.set(machineLabel, { value: machineLabel, label: machineLabel });
	}
	return [...machines.values()];
}

/** Tests an item against the filters; `machines` resolves a chosen machine ID to its label. */
export function matchesApprovalWorkbenchFilters(
	item: ApprovalWorkbenchItem,
	filters: ApprovalsQueueFilters,
	machines: readonly ApprovalMachineOption[] = [],
): boolean {
	const machineLabel =
		machines.find((machine) => machine.value === filters.machine)?.label ?? filters.machine;
	return (
		(filters.type === 'all-types' || typeByKind[item.kind] === filters.type) &&
		(!filters.machine ||
			(item.machineId === null
				? item.machineLabel === machineLabel
				: item.machineId === filters.machine)) &&
		(!filters.workspace || item.workspaces.some(({ id }) => id === filters.workspace))
	);
}

/**
 * Items per type pill under the other filters, ignoring the chosen type so siblings stay visible.
 * `machines` is the table the visible rows were matched with, built from every status.
 */
export function countApprovalTypes(
	items: readonly ApprovalWorkbenchItem[],
	filters: ApprovalsQueueFilters,
	machines: readonly ApprovalMachineOption[],
): Readonly<Record<ApprovalTypeFilter, number>> {
	const counts = { 'all-types': 0, portal: 0, agent: 0, sessions: 0, machines: 0 };
	for (const item of items) {
		if (!matchesApprovalWorkbenchFilters(item, { ...filters, type: 'all-types' }, machines))
			continue;
		counts['all-types'] += 1;
		counts[typeByKind[item.kind]] += 1;
	}
	return counts;
}

/** `3`, or `3+` when more may exist. Nothing counted in an unfinished list has no count to show. */
export function approvalCountLabel(count: number, incomplete: boolean): string | undefined {
	if (!incomplete) return String(count);
	return count === 0 ? undefined : `${String(count)}+`;
}

const composerKinds = {
	machineLogin: 'machine-login',
	sessionAction: 'session-action',
	sessionJoin: 'session-join',
	providerApproval: 'provider-approval',
	providerToolRequest: 'provider-approval',
	unknownApproval: 'external',
	providerQuestion: 'provider-question',
	portalToolApproval: 'portal-tool-approval',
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
			item.kind === 'portalToolApproval' ? item.requester : null,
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
