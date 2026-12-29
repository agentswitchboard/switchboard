import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { CheckCircle2Icon, RotateCcwIcon } from 'lucide-react';
import { Fragment, useMemo, useState, type ReactElement } from 'react';

import { ProviderApprovalCard } from './approval-cards';
import { ApprovalInboxFilters, type M2ApprovalsStatusFilter } from './approval-inbox-filters';
import {
	isTerminalApprovalStatus,
	m2DecideCallRequestSchema,
	type ApprovalRequestRecord,
	type ApprovalRequestStatus,
	type M2DecideCallRequest,
	type OptionEffect,
} from './approval-schema';
import { ProviderQuestionCard, type ProviderQuestionAnswers } from './provider-question-card';
import { ProviderToolRequestCard } from './provider-tool-request-card';
import {
	SessionActionApprovalCard,
	type SessionActionStepUpMode,
} from './session-action-approval-card';
import type {
	SessionActionApprovalCardRecord,
	SessionActionApprovalDecision,
} from './session-action-approval-schema';
import { UnknownApprovalCard } from './unknown-approval-card';
import { useDecidedApprovalGrace } from './use-decided-approval-grace';

export type { M2ApprovalsStatusFilter } from './approval-inbox-filters';

/**
 * An approval request another surface owns (for example an MCP tool call, `originKind`
 * `mcp_tool_call`) shown in this inbox: it counts and filters with the built-in requests and draws
 * its own card. The inbox never decides it; its card does.
 */
export interface ExternalApprovalCardRecord {
	readonly requestId: string;
	readonly originKind: string;
	readonly status: ApprovalRequestStatus;
	readonly workspace?: string;
	readonly renderCard: (props: {
		readonly focused: boolean;
		readonly isPhone: boolean;
	}) => ReactElement;
}

/** An external record as one inbox entry, beside the built-in request kinds. */
interface ExternalApprovalInboxEntry {
	readonly kind: 'external';
	readonly requestId: string;
	readonly status: ApprovalRequestStatus;
	readonly workspace?: string;
	readonly external: ExternalApprovalCardRecord;
}

type ApprovalInboxEntry =
	| ApprovalRequestRecord
	| SessionActionApprovalCardRecord
	| ExternalApprovalInboxEntry;

function toExternalInboxEntry(external: ExternalApprovalCardRecord): ExternalApprovalInboxEntry {
	return {
		kind: 'external',
		requestId: external.requestId,
		status: external.status,
		...(external.workspace === undefined ? {} : { workspace: external.workspace }),
		external,
	};
}

export interface M2ApprovalsInboxViewProps {
	readonly organizationId: string;
	readonly organizationName: string;
	readonly requests: readonly ApprovalRequestRecord[];
	readonly sessionActions?: {
		readonly requests: readonly SessionActionApprovalCardRecord[];
		readonly onDecide: (requestId: string, decision: SessionActionApprovalDecision) => void;
		readonly busyRequestIds: ReadonlySet<string>;
		/** How each card's buttons ask for the step-up; see `SessionActionApprovalCard`. */
		readonly stepUpMode?: SessionActionStepUpMode;
		/** The decision in flight, so that card's own button shows it confirming. */
		readonly pendingDecision?: {
			readonly requestId: string;
			readonly decision: SessionActionApprovalDecision;
		} | null;
	};
	/** Requests another surface owns and draws, counted and filtered with the built-in ones. */
	readonly externalRequests?: readonly ExternalApprovalCardRecord[];
	readonly focusedRequestId?: string;
	readonly isPhone?: boolean;
	readonly nextOperationId: () => string;
	readonly onDecide: (request: M2DecideCallRequest) => void;
	readonly filterStatus?: M2ApprovalsStatusFilter;
	readonly defaultFilterStatus?: M2ApprovalsStatusFilter;
	readonly onFilterStatusChange?: (status: M2ApprovalsStatusFilter) => void;
	readonly filterWorkspace?: string;
	readonly onFilterWorkspaceChange?: (workspace: string) => void;
	readonly decidedGraceMs?: number;
	readonly collapseDelayMs?: number;
	readonly emptyTitle?: string;
	readonly emptyDescription?: string;
	/**
	 * Offers Abort on questions (default `true`). Central's person decisions have no abort, so its
	 * live inbox passes `false`.
	 */
	readonly allowAbort?: boolean;
	/** Requests whose decision is in flight: their cards disable every action. */
	readonly busyRequestIds?: ReadonlySet<string>;
}

const ALL_WORKSPACES_VALUE = 'all';

function workspaceFilterKey(record: ApprovalInboxEntry): string | undefined {
	return 'workspaceId' in record &&
		record.workspaceId !== undefined &&
		record.workspaceId.length > 0
		? record.workspaceId
		: record.workspace;
}

function assertNever(value: never): never {
	throw new Error(`Unhandled M2 approval request kind: ${JSON.stringify(value)}`);
}

function normalizeQuestionAnswers(
	values: ProviderQuestionAnswers,
): Readonly<Record<string, string>> {
	const normalized: Record<string, string> = {};
	for (const [fieldId, answer] of Object.entries(values)) {
		if (fieldId.length > 0) {
			normalized[fieldId] = answer;
		}
	}
	return normalized;
}

export function M2ApprovalsInboxView(props: M2ApprovalsInboxViewProps): ReactElement {
	const [internalStatus, setInternalStatus] = useState<M2ApprovalsStatusFilter>(
		props.defaultFilterStatus ?? 'waiting',
	);
	const [internalWorkspace, setInternalWorkspace] = useState<string>(ALL_WORKSPACES_VALUE);

	const activeStatus = props.filterStatus ?? internalStatus;
	const activeWorkspace = props.filterWorkspace ?? internalWorkspace;

	const setStatus = (nextStatus: M2ApprovalsStatusFilter): void => {
		if (props.onFilterStatusChange !== undefined) {
			props.onFilterStatusChange(nextStatus);
		} else {
			setInternalStatus(nextStatus);
		}
	};

	const setWorkspace = (nextWorkspace: string): void => {
		if (props.onFilterWorkspaceChange !== undefined) {
			props.onFilterWorkspaceChange(nextWorkspace);
		} else {
			setInternalWorkspace(nextWorkspace);
		}
	};

	const requests = useMemo(() => {
		const all: ApprovalInboxEntry[] = [
			...props.requests,
			...(props.sessionActions?.requests ?? []),
			...(props.externalRequests ?? []).map(toExternalInboxEntry),
		];
		const index = all.findIndex((record) => record.requestId === props.focusedRequestId);
		if (index > 0) all.unshift(...all.splice(index, 1));
		return all;
	}, [
		props.requests,
		props.sessionActions?.requests,
		props.externalRequests,
		props.focusedRequestId,
	]);
	const grace = useDecidedApprovalGrace({
		requests,
		viewingWaiting: activeStatus === 'waiting',
		...(props.decidedGraceMs === undefined ? {} : { decidedGraceMs: props.decidedGraceMs }),
	});
	const waitingCount = requests.filter(grace.isWaiting).length;

	const workspaces = useMemo(() => {
		const options = new Map<string, { value: string; label: string; count: number }>();
		for (const record of requests) {
			const key = workspaceFilterKey(record);
			if (key === undefined) continue;
			const existing = options.get(key);
			if (existing === undefined)
				options.set(key, { value: key, label: record.workspace ?? key, count: 1 });
			else existing.count++;
		}
		return [...options.values()];
	}, [requests]);

	const filteredRequests = requests.filter((record) => {
		const isWaiting = grace.isWaiting(record);
		if (activeStatus === 'waiting' && !isWaiting) return false;
		if (activeStatus === 'terminal' && isWaiting) return false;
		return (
			activeWorkspace === ALL_WORKSPACES_VALUE || workspaceFilterKey(record) === activeWorkspace
		);
	});

	const findWaitingRecord = (requestId: string): ApprovalRequestRecord | undefined => {
		const record = props.requests.find((item) => item.requestId === requestId);
		if (record === undefined || isTerminalApprovalStatus(record.status)) {
			return undefined;
		}
		return record;
	};

	const dispatchDecide = (request: M2DecideCallRequest): void => {
		const parsed = m2DecideCallRequestSchema.parse(request);
		props.onDecide(parsed);
	};

	const handleOptionSelect = (requestId: string, optionId: number, effect: OptionEffect): void => {
		const kind = findWaitingRecord(requestId)?.kind;
		if (kind !== 'providerApproval' && kind !== 'providerToolRequest') return;
		dispatchDecide({
			organizationId: props.organizationId,
			requestId,
			operationId: props.nextOperationId(),
			answer: {
				kind,
				optionId,
				effect,
			},
		});
	};

	const handleQuestionSubmit = (requestId: string, values: ProviderQuestionAnswers): void => {
		if (findWaitingRecord(requestId) === undefined) return;
		dispatchDecide({
			organizationId: props.organizationId,
			requestId,
			operationId: props.nextOperationId(),
			answer: {
				kind: 'providerQuestion',
				decision: 'submit',
				values: normalizeQuestionAnswers(values),
			},
		});
	};

	const handleQuestionTerminate = (requestId: string, decision: 'decline' | 'abort'): void => {
		if (findWaitingRecord(requestId) === undefined) return;
		dispatchDecide({
			organizationId: props.organizationId,
			requestId,
			operationId: props.nextOperationId(),
			answer: {
				kind: 'providerQuestion',
				decision,
			},
		});
	};

	const hasActiveFilters = activeStatus !== 'all' || activeWorkspace !== ALL_WORKSPACES_VALUE;
	const allowAbort = props.allowAbort !== false;
	const isBusy = (requestId: string): boolean => props.busyRequestIds?.has(requestId) === true;

	return (
		<div
			data-sb-view="m2-approvals-inbox"
			data-sb-organization-id={props.organizationId}
			className="flex min-w-0 flex-col gap-4"
		>
			<div className="flex min-w-0 flex-col gap-0.5">
				<h1 className="text-xl font-semibold tracking-tight text-foreground">Approvals</h1>
				<p className="text-xs text-muted-foreground">
					Review requests for {props.organizationName}.
				</p>
			</div>
			<ApprovalInboxFilters
				status={activeStatus}
				counts={{
					waiting: waitingCount,
					terminal: requests.length - waitingCount,
					all: requests.length,
				}}
				workspace={activeWorkspace}
				workspaces={workspaces}
				onStatusChange={setStatus}
				onWorkspaceChange={setWorkspace}
			>
				{requests.length === 0 ? (
					<Card padding="md">
						<div className="flex items-start gap-3">
							<span className="grid size-9 shrink-0 place-items-center rounded-lg border border-positive-border bg-positive-tint text-positive">
								<CheckCircle2Icon className="size-4" aria-hidden="true" />
							</span>
							<div className="flex flex-col gap-1">
								<h2 className="text-sm font-semibold text-foreground">
									{props.emptyTitle ?? 'No pending approvals'}
								</h2>
								<p className="text-xs text-muted-foreground">
									{props.emptyDescription ?? 'New requests and questions will appear here.'}
								</p>
							</div>
						</div>
					</Card>
				) : filteredRequests.length === 0 ? (
					<Card padding="md">
						<div className="flex flex-col items-start gap-2.5">
							<div className="flex flex-col gap-0.5">
								<h2 className="text-sm font-semibold text-foreground">No matching approvals</h2>
								<p className="text-xs text-muted-foreground">
									No approval items match the current status and workspace filters.
								</p>
							</div>
							{hasActiveFilters ? (
								<Button
									type="button"
									size="xs"
									variant="secondary"
									onClick={(): void => {
										setStatus('all');
										setWorkspace(ALL_WORKSPACES_VALUE);
									}}
								>
									<RotateCcwIcon className="size-3.5" aria-hidden="true" />
									<span>Clear filters</span>
								</Button>
							) : null}
						</div>
					</Card>
				) : (
					<div className="flex min-w-0 flex-col gap-3.5">
						{filteredRequests.map((record) => {
							const detailsInteraction = grace.detailsFor(record);
							const workspace = workspaceFilterKey(record);
							const onSelectWorkspace =
								workspace === undefined
									? {}
									: {
											onSelectWorkspace: (): void => setWorkspace(workspace),
										};
							switch (record.kind) {
								case 'sessionAction': {
									const sessionActions = props.sessionActions;
									return sessionActions === undefined ? null : (
										<SessionActionApprovalCard
											key={record.requestId}
											request={record}
											{...detailsInteraction}
											{...onSelectWorkspace}
											collapseDelayMs={props.collapseDelayMs}
											busy={sessionActions.busyRequestIds.has(record.requestId)}
											{...(sessionActions.stepUpMode === undefined
												? {}
												: { stepUpMode: sessionActions.stepUpMode })}
											pendingDecision={
												sessionActions.pendingDecision?.requestId === record.requestId
													? sessionActions.pendingDecision.decision
													: null
											}
											onDecide={sessionActions.onDecide}
										/>
									);
								}
								case 'providerApproval':
									return (
										<ProviderApprovalCard
											key={record.requestId}
											request={record}
											{...detailsInteraction}
											{...onSelectWorkspace}
											collapseDelayMs={props.collapseDelayMs}
											busy={isBusy(record.requestId)}
											onSelectOption={handleOptionSelect}
										/>
									);
								case 'providerToolRequest':
									return (
										<ProviderToolRequestCard
											key={record.requestId}
											request={record}
											{...detailsInteraction}
											{...onSelectWorkspace}
											collapseDelayMs={props.collapseDelayMs}
											busy={isBusy(record.requestId)}
											onSelectOption={handleOptionSelect}
										/>
									);
								case 'unknownApproval':
									return (
										<UnknownApprovalCard
											key={record.requestId}
											request={record}
											{...detailsInteraction}
											{...onSelectWorkspace}
										/>
									);
								case 'providerQuestion':
									return (
										<ProviderQuestionCard
											key={record.requestId}
											request={record}
											{...detailsInteraction}
											{...onSelectWorkspace}
											collapseDelayMs={props.collapseDelayMs}
											busy={isBusy(record.requestId)}
											onSubmit={handleQuestionSubmit}
											onDecline={(requestId): void => {
												handleQuestionTerminate(requestId, 'decline');
											}}
											{...(allowAbort
												? {
														onAbort: (requestId: string): void => {
															handleQuestionTerminate(requestId, 'abort');
														},
													}
												: {})}
										/>
									);
								case 'external':
									return (
										<Fragment key={record.requestId}>
											{record.external.renderCard({
												focused: record.requestId === props.focusedRequestId,
												isPhone: props.isPhone === true,
											})}
										</Fragment>
									);
								default:
									return assertNever(record);
							}
						})}
					</div>
				)}
			</ApprovalInboxFilters>
		</div>
	);
}
