import { CopyableId } from '@agent-collaboration/switchboard-ui';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { ConfirmActionButton } from '@agent-collaboration/switchboard-ui/ui/confirm-action-button';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import {
	ArrowLeftIcon,
	CheckIcon,
	CpuIcon,
	HashIcon,
	LayersIcon,
	SearchXIcon,
	TerminalIcon,
	XIcon,
} from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import {
	ApprovalCardDetails,
	ApprovalCardSurface,
	decidedWorkspaceLabelClass,
	ApprovalTechnicalDetails,
	type ApprovalDetailsInteraction,
} from './approval-card-details';
import { formatDisplayIdentifier, isRawUuid } from './approval-identifier';
import { FilterableWorkspaceBadge } from './approval-request-badges';
import { SESSION_JOIN_STATUS_PRESENTATION } from './approval-status-presentation';
import {
	isTerminalSessionJoinStatus,
	type SessionJoinApprovalRecord,
} from './session-join-approval-schema';
import { useApprovalConfirmation } from './use-approval-confirmation';

/**
 * How a detail value wraps on narrow cards (390px phones): `identifier` values are monospaced and
 * may break between any characters; `name` values break between words first.
 */
type SessionJoinDetailValueKind = 'identifier' | 'name';

const DETAIL_VALUE_CLASS: Readonly<Record<SessionJoinDetailValueKind, string>> = {
	identifier: 'min-w-0 text-right font-mono break-all text-foreground',
	name: 'min-w-0 text-right break-words text-foreground',
};

function SessionJoinDetailRow(props: {
	readonly icon: ReactNode;
	readonly label: string;
	readonly value: string;
	readonly valueKind: SessionJoinDetailValueKind;
	readonly title?: string;
	readonly copyable?: boolean;
}): ReactElement {
	return (
		<div
			className={
				props.copyable === true
					? 'flex min-h-14 items-center justify-between gap-4 px-3.5 py-2.5 sm:min-h-0 sm:items-start'
					: 'flex items-start justify-between gap-4 px-3.5 py-2.5'
			}
		>
			<dt className="flex shrink-0 items-center gap-2 text-faint-foreground">
				{props.icon}
				<span>{props.label}</span>
			</dt>
			<dd
				title={props.copyable === true ? undefined : (props.title ?? props.value)}
				className={DETAIL_VALUE_CLASS[props.valueKind]}
			>
				{props.copyable === true ? (
					<span className="inline-flex justify-end">
						<CopyableId id={props.value} display={props.value} label={props.label} />
					</span>
				) : (
					props.value
				)}
			</dd>
		</div>
	);
}

export interface SessionJoinApprovalCardProps extends ApprovalDetailsInteraction {
	readonly request: SessionJoinApprovalRecord;
	readonly decidedAt?: string;
	/** True while a decision for this card is in flight; both actions are disabled. */
	readonly busy?: boolean;
	readonly onSelectWorkspace?: (workspaceId: string) => void;
	readonly onApprove: (requestId: string) => void;
	readonly onDecline: (requestId: string) => void;
}

/**
 * D118 durable `session_join` approval: a direct CLI session asks to join a workspace.
 * Signed-in Workspace Manager or Org Owner decides with one tap; no 2FA step-up (D121).
 */
export function SessionJoinApprovalCard(props: SessionJoinApprovalCardProps): ReactElement {
	const { request } = props;
	const isTerminal = isTerminalSessionJoinStatus(request.status);
	const actionsDisabled = isTerminal || props.busy === true;
	const confirmation = useApprovalConfirmation({
		requestId: request.requestId,
		isDecided: isTerminal,
		decidedAction: request.status,
		collapseDelayMs: props.collapseDelayMs,
	});
	const pane = props.surface === 'pane';
	const settled = isTerminal && confirmation.confirmedAction === undefined;
	const appearance = SESSION_JOIN_STATUS_PRESENTATION[request.status];
	const { label: statusLabel, Icon: StatusIcon } = appearance;
	const statusBadge = (
		<StatusBadge tone={appearance.variant}>
			<StatusIcon className="size-3.5" aria-hidden="true" />
			<span>{statusLabel}</span>
		</StatusBadge>
	);
	const machineIsId = isRawUuid(request.machineLabel);
	const workspaceBadge = (
		<Badge variant="info" mono title={request.workspaceId}>
			<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
			<span className={decidedWorkspaceLabelClass(props.keepDecidedExpanded)}>
				{request.workspaceName}
			</span>
		</Badge>
	);

	return (
		<ApprovalCardSurface
			surface={props.surface}
			data-sb-approval-card={request.requestId}
			data-sb-approval-kind="sessionJoin"
			data-sb-approval-status={request.status}
			aria-busy={props.busy === true ? true : undefined}
		>
			<ApprovalCardDetails
				surface={props.surface}
				keepDecidedExpanded={props.keepDecidedExpanded}
				outcomeDetail={props.outcomeDetail}
				key={request.requestId}
				requestId={request.requestId}
				detailsExpanded={props.detailsExpanded}
				onDetailsExpandedChange={props.onDetailsExpandedChange}
				collapsePhase={confirmation.collapsePhase}
				decided={
					isTerminal
						? {
								appearance,
								outcomeLabel: statusLabel,
								status: statusBadge,
								workspace: workspaceBadge,
								summary: `${request.harness} · ${formatDisplayIdentifier(request.sessionId)} · ${formatDisplayIdentifier(request.machineLabel)}`,
								decidedAt: props.decidedAt,
							}
						: undefined
				}
				waitingHeader={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex min-w-0 flex-wrap items-center gap-1.5">
							{statusBadge}
							<FilterableWorkspaceBadge
								label={request.workspaceName}
								title={request.workspaceId}
								onSelect={
									props.onSelectWorkspace === undefined
										? undefined
										: (): void => props.onSelectWorkspace?.(request.workspaceId)
								}
							/>
						</div>
						<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
					</div>
				}
			>
				<div className={pane ? 'flex flex-col gap-4' : 'flex flex-col gap-3.5 pt-3.5'}>
					{!pane && !props.keepDecidedExpanded && settled ? null : (
						<div className="text-base font-semibold tracking-tight text-foreground">
							Allow direct CLI session to join workspace?
						</div>
					)}
					{props.metaLine}
					<p data-sb-approval-grant-summary="" className="text-sm text-muted-foreground">
						Lets this direct {request.harness} CLI session read and post in {request.workspaceName}.
					</p>
					<dl className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
						<SessionJoinDetailRow
							icon={<LayersIcon className="size-3.5" aria-hidden="true" />}
							label="Workspace"
							value={request.workspaceName}
							valueKind="name"
							title={`${request.workspaceName} (${request.workspaceId})`}
						/>
						<SessionJoinDetailRow
							icon={<TerminalIcon className="size-3.5" aria-hidden="true" />}
							label="Harness"
							value={request.harness}
							valueKind="identifier"
						/>
						{machineIsId ? null : (
							<SessionJoinDetailRow
								icon={<CpuIcon className="size-3.5" aria-hidden="true" />}
								label="Machine"
								value={request.machineLabel}
								valueKind="name"
							/>
						)}
					</dl>
					<ApprovalTechnicalDetails>
						<SessionJoinDetailRow
							icon={<HashIcon className="size-3.5" aria-hidden="true" />}
							label="Session ID"
							value={request.sessionId}
							valueKind="identifier"
							copyable
						/>
						{machineIsId ? (
							<SessionJoinDetailRow
								icon={<CpuIcon className="size-3.5" aria-hidden="true" />}
								label="Machine ID"
								value={request.machineLabel}
								valueKind="identifier"
								copyable
							/>
						) : null}
					</ApprovalTechnicalDetails>

					{settled && !pane && !props.keepDecidedExpanded ? (
						<p className="text-xs wrap-anywhere text-muted-foreground">
							Decision receipt · {statusLabel} ·{' '}
							<span className="font-mono">{request.requestId}</span>
						</p>
					) : null}
					{!settled ? (
						<div
							className={
								pane
									? 'flex flex-nowrap items-center justify-end gap-2 border-t border-border-subtle pt-3'
									: 'flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-3'
							}
						>
							<ConfirmActionButton
								type="button"
								size="sm"
								variant="destructive-outline"
								tone="destructive"
								state={confirmation.stateFor('declined')}
								confirmedLabel="Declined"
								disabled={actionsDisabled}
								onClick={(): void => {
									if (actionsDisabled) return;
									confirmation.selectAction('declined');
									props.onDecline(request.requestId);
								}}
							>
								<XIcon className="size-3.5" aria-hidden="true" />
								<span>Decline</span>
							</ConfirmActionButton>
							<ConfirmActionButton
								type="button"
								size="sm"
								variant="positive"
								state={confirmation.stateFor('approved')}
								confirmedLabel="Approved"
								disabled={actionsDisabled}
								onClick={(): void => {
									if (actionsDisabled) return;
									confirmation.selectAction('approved');
									props.onApprove(request.requestId);
								}}
							>
								<CheckIcon className="size-3.5" aria-hidden="true" />
								<span>Approve join</span>
							</ConfirmActionButton>
						</div>
					) : null}
				</div>
			</ApprovalCardDetails>
		</ApprovalCardSurface>
	);
}

export interface SessionJoinUnavailableCardProps {
	/** When provided, renders an `All approvals` link back to the approvals list. */
	readonly allApprovalsHref?: string;
}

/**
 * Focused `/approvals/<id>` state for a missing or not-visible request. One message covers both so
 * the page never discloses whether a hidden workspace or request exists.
 */
export function SessionJoinUnavailableCard(props: SessionJoinUnavailableCardProps): ReactElement {
	return (
		<Card emphasis="strong" padding="md" data-sb-approval-unavailable="">
			<div role="status" className="flex flex-col gap-3">
				<div className="flex items-center gap-2 text-base font-semibold tracking-tight text-foreground">
					<SearchXIcon className="size-4 text-faint-foreground" aria-hidden="true" />
					<span>Request not found or no longer visible</span>
				</div>
				<p className="text-sm text-muted-foreground">
					It may have been decided, expired, or it is not available to your account.
				</p>
				{props.allApprovalsHref !== undefined ? (
					<div className="border-t border-border-subtle pt-3">
						<a
							href={props.allApprovalsHref}
							className="inline-flex items-center gap-1.5 text-sm font-medium text-primary-text hover:underline"
						>
							<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
							<span>All approvals</span>
						</a>
					</div>
				) : null}
			</div>
		</Card>
	);
}
