import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import { LayersIcon, type LucideIcon } from 'lucide-react';
import type { KeyboardEvent, ReactElement, ReactNode } from 'react';

import {
	ApprovalCardDetails,
	ApprovalCardSurface,
	decidedWorkspaceLabelClass,
	type ApprovalDetailsInteraction,
} from './approval-card-details';
import { ApprovalOriginBadges } from './approval-request-badges';
import {
	isTerminalApprovalStatus,
	type ApprovalRequestRecord,
	type OfferedOption,
} from './approval-schema';
import { requestPresentation } from './approval-status-presentation';
import { passAttribution, passScope } from './timed-passes/approval-pass-attribution';
import type { ApprovalCollapsePhase } from './use-approval-confirmation';
import { visibleLiteralText } from './visible-literal-text';

export interface ProviderRequestCardFrameProps extends ApprovalDetailsInteraction {
	readonly request: ApprovalRequestRecord;
	/** What the request is while it waits; an ended one shows its outcome instead. */
	readonly waiting: { readonly heading: string; readonly Icon: LucideIcon };
	readonly summary: string;
	readonly collapsePhase: ApprovalCollapsePhase;
	/** The answer the receipt names, when this reader gave one. */
	readonly chosenOption?: OfferedOption | undefined;
	readonly onSelectWorkspace?: ((workspaceId: string) => void) | undefined;
	readonly onCardKeyDown?: ((event: KeyboardEvent<HTMLElement>) => void) | undefined;
	readonly children: ReactNode;
	/** The buttons, while there is something to decide or confirm. */
	readonly actions: ReactNode;
}

/** The status, origin and expiry around an agent's request, waiting or ended. */
export function ProviderRequestCardFrame(props: ProviderRequestCardFrameProps): ReactElement {
	const { onCardKeyDown, onSelectWorkspace, request } = props;
	const { workspace, workspaceId } = request;
	const pane = props.surface === 'pane';
	const terminal = isTerminalApprovalStatus(request.status);
	const appearance = requestPresentation(request);
	const statusText = terminal ? appearance.label : props.waiting.heading;
	const StatusIcon = terminal ? appearance.Icon : props.waiting.Icon;
	const attribution = passAttribution(request);
	const statusBadge = (
		<>
			<StatusBadge tone={appearance.variant}>
				<StatusIcon className="size-3.5" aria-hidden="true" />
				<span>{statusText}</span>
			</StatusBadge>
			{attribution && request.decidedByLease ? (
				<Badge variant="info" title={request.decidedByLease.approvalGrantLeaseId}>
					{passScope(request.decidedByLease.targetKind)}
				</Badge>
			) : null}
		</>
	);
	return (
		<ApprovalCardSurface
			surface={props.surface}
			data-sb-approval-card={request.requestId}
			data-sb-approval-kind={request.kind}
			data-sb-approval-status={request.status}
			{...(onCardKeyDown === undefined ? {} : { tabIndex: -1, onKeyDown: onCardKeyDown })}
		>
			<ApprovalCardDetails
				surface={props.surface}
				keepDecidedExpanded={props.keepDecidedExpanded}
				outcomeDetail={props.outcomeDetail ?? attribution}
				key={request.requestId}
				requestId={request.requestId}
				detailsExpanded={props.detailsExpanded}
				onDetailsExpandedChange={props.onDetailsExpandedChange}
				collapsePhase={props.collapsePhase}
				decided={
					terminal
						? {
								appearance,
								outcomeLabel: appearance.label,
								status: statusBadge,
								workspace:
									workspace === undefined ? null : (
										<Badge variant="info" mono>
											<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
											<span
												className={decidedWorkspaceLabelClass(props.keepDecidedExpanded)}
												title={workspace}
											>
												{workspace}
											</span>
										</Badge>
									),
								decidedAt: request.decidedAt,
								summary: props.summary,
							}
						: undefined
				}
				waitingHeader={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex min-w-0 flex-wrap items-center gap-1.5">
							{statusBadge}
							<ApprovalOriginBadges
								workspace={workspace}
								onSelectWorkspace={
									workspaceId === undefined || onSelectWorkspace === undefined
										? undefined
										: (): void => onSelectWorkspace(workspaceId)
								}
								originKind={request.originKind}
								machineId={request.machineId}
							/>
						</div>
						<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
					</div>
				}
			>
				<div className={pane ? 'flex flex-col gap-4' : 'flex flex-col gap-3.5 pt-3.5'}>
					{!pane && terminal && props.collapsePhase !== 'confirming' ? (
						<ApprovalOriginBadges
							workspace={undefined}
							originKind={request.originKind}
							machineId={request.machineId}
						/>
					) : null}
					{props.children}
					{props.actions === null &&
					terminal &&
					!pane &&
					!props.keepDecidedExpanded &&
					request.kind !== 'unknownApproval' ? (
						<p className="text-xs wrap-anywhere text-muted-foreground">
							Decision receipt ·{' '}
							{props.chosenOption === undefined
								? statusText
								: visibleLiteralText(props.chosenOption.label)}{' '}
							· <span className="font-mono">{request.requestId}</span>
						</p>
					) : null}
					{props.actions}
				</div>
			</ApprovalCardDetails>
		</ApprovalCardSurface>
	);
}
