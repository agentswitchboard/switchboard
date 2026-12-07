import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { CheckCircle2Icon, LayersIcon, RotateCcwIcon } from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';

import { ProviderApprovalCard, UnprovenCallCard } from './approval-cards';
import {
	isTerminalApprovalStatus,
	m2DecideCallRequestSchema,
	type ApprovalRequestRecord,
	type M2DecideCallRequest,
	type OptionEffect,
	type UnprovenCallDecision,
} from './approval-schema';
import { ProviderQuestionCard, type ProviderQuestionAnswers } from './provider-question-card';

export type M2ApprovalsStatusFilter = 'all' | 'waiting' | 'terminal';

export interface M2ApprovalsInboxViewProps {
	readonly organizationId: string;
	readonly organizationName: string;
	readonly requests: readonly ApprovalRequestRecord[];
	readonly isPhone?: boolean;
	readonly nextOperationId: () => string;
	readonly onDecide: (request: M2DecideCallRequest) => void;
	readonly filterStatus?: M2ApprovalsStatusFilter;
	readonly onFilterStatusChange?: (status: M2ApprovalsStatusFilter) => void;
	readonly filterWorkspace?: string;
	readonly onFilterWorkspaceChange?: (workspace: string) => void;
	readonly emptyTitle?: string;
	readonly emptyDescription?: string;
	/**
	 * Offers Abort on unproven calls and questions (default `true`). Central's person decisions
	 * have no abort, so its live inbox passes `false`.
	 */
	readonly allowAbort?: boolean;
	/** Requests whose decision is in flight: their cards disable every action. */
	readonly busyRequestIds?: ReadonlySet<string>;
}

const ALL_WORKSPACES_VALUE = 'all';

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
	const [internalStatus, setInternalStatus] = useState<M2ApprovalsStatusFilter>('all');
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

	const waitingCount = useMemo(
		() => props.requests.filter((record) => !isTerminalApprovalStatus(record.status)).length,
		[props.requests],
	);
	const terminalCount = props.requests.length - waitingCount;

	const workspaces = useMemo(() => {
		const seen = new Set<string>();
		const ordered: string[] = [];
		for (const record of props.requests) {
			// A request without provenance names no workspace and adds no filter.
			if (record.workspace !== undefined && !seen.has(record.workspace)) {
				seen.add(record.workspace);
				ordered.push(record.workspace);
			}
		}
		return ordered;
	}, [props.requests]);

	const filteredRequests = useMemo(() => {
		return props.requests.filter((record) => {
			if (activeStatus === 'waiting' && isTerminalApprovalStatus(record.status)) {
				return false;
			}
			if (activeStatus === 'terminal' && !isTerminalApprovalStatus(record.status)) {
				return false;
			}
			if (activeWorkspace !== ALL_WORKSPACES_VALUE && record.workspace !== activeWorkspace) {
				return false;
			}
			return true;
		});
	}, [props.requests, activeStatus, activeWorkspace]);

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

	const handleProviderApproval = (
		requestId: string,
		optionId: number,
		effect: OptionEffect,
	): void => {
		if (findWaitingRecord(requestId) === undefined) return;
		dispatchDecide({
			organizationId: props.organizationId,
			requestId,
			operationId: props.nextOperationId(),
			answer: {
				kind: 'providerApproval',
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

	const handleUnprovenCall = (requestId: string, decision: UnprovenCallDecision): void => {
		if (findWaitingRecord(requestId) === undefined) return;
		dispatchDecide({
			organizationId: props.organizationId,
			requestId,
			operationId: props.nextOperationId(),
			answer: {
				kind: 'unprovenCall',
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
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col gap-0.5">
					<div className="flex flex-wrap items-center gap-2">
						<h1 className="text-xl font-semibold tracking-tight text-foreground">Approvals</h1>
						{waitingCount > 0 ? (
							<Badge variant="warning" dot>
								{waitingCount} waiting
							</Badge>
						) : (
							<Badge variant="positive" dot>
								All clear
							</Badge>
						)}
					</div>
					<p className="text-xs text-muted-foreground">
						One-tap agent and tool approvals in {props.organizationName}.
					</p>
				</div>
			</div>

			{props.requests.length > 0 ? (
				<div
					className={
						props.isPhone === true
							? 'flex flex-col gap-2'
							: 'flex flex-wrap items-center justify-between gap-2'
					}
				>
					<div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1.5">
						<Button
							type="button"
							size="xs"
							variant={activeStatus === 'all' ? 'secondary' : 'chip'}
							aria-pressed={activeStatus === 'all'}
							onClick={(): void => {
								setStatus('all');
							}}
						>
							All ({props.requests.length})
						</Button>
						<Button
							type="button"
							size="xs"
							variant={activeStatus === 'waiting' ? 'secondary' : 'chip'}
							aria-pressed={activeStatus === 'waiting'}
							onClick={(): void => {
								setStatus('waiting');
							}}
						>
							Waiting ({waitingCount})
						</Button>
						<Button
							type="button"
							size="xs"
							variant={activeStatus === 'terminal' ? 'secondary' : 'chip'}
							aria-pressed={activeStatus === 'terminal'}
							onClick={(): void => {
								setStatus('terminal');
							}}
						>
							Resolved ({terminalCount})
						</Button>
					</div>

					{workspaces.length > 0 ? (
						<div role="group" aria-label="Filter by workspace" className="flex flex-wrap gap-1.5">
							<Button
								type="button"
								size="xs"
								variant={activeWorkspace === ALL_WORKSPACES_VALUE ? 'secondary' : 'chip'}
								aria-pressed={activeWorkspace === ALL_WORKSPACES_VALUE}
								onClick={(): void => {
									setWorkspace(ALL_WORKSPACES_VALUE);
								}}
							>
								All workspaces
							</Button>
							{workspaces.map((workspace) => (
								<Button
									key={workspace}
									type="button"
									size="xs"
									variant={activeWorkspace === workspace ? 'secondary' : 'chip'}
									aria-pressed={activeWorkspace === workspace}
									onClick={(): void => {
										setWorkspace(workspace);
									}}
								>
									<LayersIcon className="size-3" aria-hidden="true" />
									<span className="font-mono">{workspace}</span>
								</Button>
							))}
						</div>
					) : null}
				</div>
			) : null}

			{props.requests.length === 0 ? (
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
								{props.emptyDescription ??
									`Agent tool requests, questions, and unproven calls in ${props.organizationName} will appear here.`}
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
						switch (record.kind) {
							case 'providerApproval':
								return (
									<ProviderApprovalCard
										key={record.requestId}
										request={record}
										busy={isBusy(record.requestId)}
										onSelectOption={handleProviderApproval}
									/>
								);
							case 'providerQuestion':
								return (
									<ProviderQuestionCard
										key={record.requestId}
										request={record}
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
							case 'unprovenCall':
								return (
									<UnprovenCallCard
										key={record.requestId}
										request={record}
										allowAbort={allowAbort}
										busy={isBusy(record.requestId)}
										onDecide={handleUnprovenCall}
									/>
								);
							default:
								return assertNever(record);
						}
					})}
				</div>
			)}
		</div>
	);
}
