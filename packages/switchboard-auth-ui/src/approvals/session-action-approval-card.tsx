import {
	ArmedActionButton,
	type ArmedActionPhase,
} from '@agent-collaboration/switchboard-ui/ui/armed-action-button';
import { Badge, type BadgeProps } from '@agent-collaboration/switchboard-ui/ui/badge';
import { ConfirmActionButton } from '@agent-collaboration/switchboard-ui/ui/confirm-action-button';
import {
	CheckCircle2Icon,
	CheckIcon,
	ClockIcon,
	KeyRoundIcon,
	LayersIcon,
	ShieldAlertIcon,
	TerminalIcon,
	XCircleIcon,
	XIcon,
} from 'lucide-react';
import { useCallback, useState, type ReactElement, type ReactNode } from 'react';

import { formatShortId } from '../admin/format-short-id';
import {
	ApprovalCardDetails,
	ApprovalCardSurface,
	approvalOutcomeLabel,
	decidedWorkspaceLabelClass,
	ApprovalTechnicalDetails,
	type ApprovalDetailsInteraction,
} from './approval-card-details';
import { isRawUuid } from './approval-identifier';
import { FilterableWorkspaceBadge } from './approval-request-badges';
import type {
	SessionActionApprovalCardRecord,
	SessionActionApprovalDecision,
} from './session-action-approval-schema';
import { useApprovalConfirmation } from './use-approval-confirmation';

const statusAppearance = {
	approved: { label: 'Approved', variant: 'positive', Icon: CheckCircle2Icon },
	declined: { label: 'Declined', variant: 'destructive', Icon: XCircleIcon },
	expired: { label: 'Expired', variant: 'neutral', Icon: ClockIcon },
	withdrawn: { label: 'Withdrawn', variant: 'neutral', Icon: XCircleIcon },
	superseded: { label: 'Superseded', variant: 'neutral', Icon: ClockIcon },
} satisfies Record<
	Exclude<SessionActionApprovalCardRecord['status'], 'waiting'>,
	{
		readonly label: string;
		readonly variant: BadgeProps['variant'];
		readonly Icon: typeof CheckCircle2Icon;
	}
>;

const harnessLabels: Readonly<
	Record<
		Extract<SessionActionApprovalCardRecord['subject'], { kind: 'sessionAdmission' }>['harness'],
		string
	>
> = {
	codex: 'Codex',
	claude: 'Claude Code',
	cursor: 'Cursor',
	antigravity: 'Antigravity',
};

interface Detail {
	readonly label: string;
	readonly value: ReactNode;
	readonly identifier?: boolean;
}

/** The workspace's name when central named it; otherwise its ID, shortened. */
function workspaceLabel(request: SessionActionApprovalCardRecord): string {
	return request.workspace === request.workspaceId
		? formatShortId(request.workspaceId)
		: request.workspace;
}

interface ActionDetails {
	readonly title: string;
	readonly summary: string;
	readonly grantSummary: string;
	readonly rows: readonly Detail[];
	readonly technicalRows: readonly Detail[];
}

export function formatSessionMode(mode: string): string {
	if (mode === 'bypassPermissions') return 'Full access (bypass permissions)';
	return mode === 'auto' ? 'Auto' : mode;
}

function identifierDetail(label: string, value: string): Detail {
	return { label, value, identifier: true };
}

function actionDetails(request: SessionActionApprovalCardRecord, workspace: string): ActionDetails {
	const { subject } = request;
	const workspaceRow: Detail = {
		label: 'Workspace',
		value: <span title={request.workspaceId}>{workspace}</span>,
	};
	if (subject.kind === 'sessionAdmission') {
		const harness = harnessLabels[subject.harness];
		return {
			title: 'Admit local chat session to workspace?',
			summary: `Session admission · ${harness}`,
			grantSummary: `Lets this local ${harness} session read and post in ${workspace}.`,
			rows: [workspaceRow, { label: 'Harness', value: harness }],
			technicalRows: [identifierDetail('Session ID', subject.agentSessionId)],
		};
	}
	const { target } = subject;
	const mode = formatSessionMode(target.mode);
	const modeRow: Detail = { label: 'Mode', value: mode, identifier: mode === target.mode };
	if (target.kind === 'createSession') {
		return {
			title: 'Allow full access for new session?',
			summary: 'Full access · Create session',
			grantSummary: `Starts a new session on ${target.endpointId} in ${workspace} with ${mode.toLowerCase()} without per-command approval.`,
			rows: [
				{ label: 'Action', value: 'Create session' },
				modeRow,
				workspaceRow,
				{ label: 'Endpoint', value: target.endpointId, identifier: true },
			],
			technicalRows: [identifierDetail('Operation ID', target.operationId)],
		};
	}
	return {
		title: 'Elevate running session to full access?',
		summary: 'Full access · Elevate session',
		grantSummary: `Grants this running session in ${workspace} ${mode.toLowerCase()} without per-command approval.`,
		rows: [{ label: 'Action', value: 'Elevate session' }, modeRow, workspaceRow],
		technicalRows: [
			identifierDetail('Session ID', target.agentSessionId),
			identifierDetail('Central session', target.centralSessionId),
		],
	};
}

function renderDetailRow({ label, value, identifier }: Detail): ReactElement {
	return (
		<div key={label} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
			<dt className="shrink-0 text-faint-foreground">{label}</dt>
			<dd
				className={
					identifier
						? 'min-w-0 text-right font-mono break-all'
						: 'min-w-0 text-right wrap-anywhere whitespace-pre-wrap'
				}
			>
				{value}
			</dd>
		</div>
	);
}

/**
 * How a session decision's buttons ask for the step-up:
 * - `immediate`: one press decides; a step-up, if Central asks for one, opens elsewhere.
 * - `armed-confirm`: two presses confirm an already fresh session without promising a passkey.
 * - `armed-passkey`: the press arms the button into `Confirm with passkey`; its second press decides
 *   and the passkey confirms it, the button showing `Confirming…` meanwhile.
 */
export type SessionActionStepUpMode = 'immediate' | 'armed-confirm' | 'armed-passkey';

export interface SessionActionApprovalCardProps extends ApprovalDetailsInteraction {
	readonly request: SessionActionApprovalCardRecord;
	readonly busy?: boolean;
	/** Defaults to `immediate`. */
	readonly stepUpMode?: SessionActionStepUpMode;
	/** While `busy`, the decision whose armed button shows `Confirming…`. */
	readonly pendingDecision?: SessionActionApprovalDecision | null;
	/** How long an armed button waits before it can confirm; defaults to 500 ms. */
	readonly armDelayMs?: number;
	readonly onSelectWorkspace?: (workspaceId: string) => void;
	readonly onDecide: (requestId: string, decision: SessionActionApprovalDecision) => void;
}

const armedCaptions: Readonly<Record<SessionActionApprovalDecision, string>> = {
	approve: 'Confirm with your passkey to finish.',
	decline: 'Decline with your passkey to finish.',
};
const armedConfirmCaptions: Readonly<Record<SessionActionApprovalDecision, string>> = {
	approve: 'Confirm to finish.',
	decline: 'Confirm decline to finish.',
};

export function SessionActionApprovalCard(props: SessionActionApprovalCardProps): ReactElement {
	const { request } = props;
	const armedPasskey = props.stepUpMode === 'armed-passkey';
	// Show the caption only once the second press can confirm.
	const [armedDecision, setArmedDecision] = useState<SessionActionApprovalDecision | null>(null);
	const onDeclinePhase = useCallback((phase: ArmedActionPhase): void => {
		setArmedDecision((current) =>
			phase === 'armed' ? 'decline' : current === 'decline' ? null : current,
		);
	}, []);
	const onApprovePhase = useCallback((phase: ArmedActionPhase): void => {
		setArmedDecision((current) =>
			phase === 'armed' ? 'approve' : current === 'approve' ? null : current,
		);
	}, []);
	const workspace = workspaceLabel(request);
	const action = actionDetails(request, workspace);
	const fullAccess = request.subject.kind === 'sessionFullAccess';
	const KindIcon = fullAccess ? ShieldAlertIcon : TerminalIcon;
	const status = request.status === 'waiting' ? null : statusAppearance[request.status];
	const actionsDisabled = status !== null || props.busy === true;
	const confirmation = useApprovalConfirmation({
		requestId: request.requestId,
		isDecided: status !== null,
		decidedAction: request.status,
		collapseDelayMs: props.collapseDelayMs,
	});
	const rows = [...action.rows];
	const technicalRows = [...action.technicalRows];
	if (
		request.subject.kind === 'sessionFullAccess' &&
		request.subject.requestedBySessionId !== null
	) {
		technicalRows.push(identifierDetail('Requested by', request.subject.requestedBySessionId));
	}
	if (isRawUuid(request.machineLabel)) {
		technicalRows.push(identifierDetail('Machine ID', request.machineLabel));
	} else {
		rows.push({ label: 'Machine', value: request.machineLabel });
		if (request.machineId !== undefined)
			technicalRows.push(identifierDetail('Machine ID', request.machineId));
	}
	if (request.consumedAt !== null) {
		rows.push({
			label: 'Consumed',
			value: (
				<time dateTime={request.consumedAt}>{new Date(request.consumedAt).toLocaleString()}</time>
			),
		});
	}
	const workspaceBadge = (
		<Badge variant="info" mono title={request.workspaceId}>
			<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
			<span className={decidedWorkspaceLabelClass(props.keepDecidedExpanded)}>{workspace}</span>
		</Badge>
	);

	return (
		<ApprovalCardSurface
			surface={props.surface}
			data-sb-approval-card={request.requestId}
			data-sb-approval-kind={request.subject.kind}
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
					status === null
						? undefined
						: {
								outcomeLabel: approvalOutcomeLabel(request),
								status: (
									<Badge variant={status.variant}>
										<status.Icon className="size-3.5" aria-hidden="true" />
										<span>{status.label}</span>
									</Badge>
								),
								workspace: workspaceBadge,
								summary: action.summary,
								decidedAt: request.decidedAt ?? undefined,
							}
				}
				waitingHeader={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex min-w-0 flex-wrap items-center gap-1.5">
							<Badge variant={fullAccess ? 'warning' : 'neutral'}>
								<KindIcon className="size-3.5" aria-hidden="true" />
								<span>{fullAccess ? 'Full access' : 'Session admission'}</span>
							</Badge>
							<FilterableWorkspaceBadge
								label={workspace}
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
				<div
					className={
						props.surface === 'pane' ? 'flex flex-col gap-4' : 'flex flex-col gap-3.5 pt-3.5'
					}
				>
					<h2 className="text-base font-semibold tracking-tight text-foreground">{action.title}</h2>
					{props.metaLine}
					<p data-sb-approval-grant-summary="" className="text-sm text-muted-foreground">
						{action.grantSummary}
					</p>
					{request.subject.kind === 'sessionFullAccess' && request.subject.note !== null ? (
						<div
							data-sb-approval-note=""
							className="rounded-lg border border-border-subtle bg-input/60 px-3.5 py-2.5 text-sm text-foreground"
						>
							<div className="mb-1 text-xs font-medium text-faint-foreground">Note</div>
							<p className="whitespace-pre-wrap wrap-anywhere">{request.subject.note}</p>
						</div>
					) : null}
					<dl className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
						{rows.map(renderDetailRow)}
					</dl>
					{technicalRows.length > 0 ? (
						<ApprovalTechnicalDetails>
							{technicalRows.map(renderDetailRow)}
						</ApprovalTechnicalDetails>
					) : null}
					{status === null || confirmation.confirmedAction !== undefined ? (
						armedPasskey || props.stepUpMode === 'armed-confirm' ? (
							<div className="flex flex-col items-end gap-2 border-t border-border-subtle pt-3">
								{armedDecision !== null ? (
									<p className="text-right text-xs text-muted-foreground">
										{(armedPasskey ? armedCaptions : armedConfirmCaptions)[armedDecision]}
									</p>
								) : null}
								<div className="flex flex-nowrap items-center justify-end gap-2">
									<ArmedActionButton
										label="Decline"
										armedLabel={armedPasskey ? 'Decline with passkey' : 'Confirm decline'}
										pendingLabel="Confirming…"
										confirmedLabel="Declined"
										variant="destructive-outline"
										armedVariant="destructive-solid"
										tone="destructive"
										size="sm"
										icon={<XIcon className="size-3.5" aria-hidden="true" />}
										armedIcon={
											armedPasskey ? (
												<KeyRoundIcon className="size-3.5" aria-hidden="true" />
											) : (
												<XIcon className="size-3.5" aria-hidden="true" />
											)
										}
										{...(props.armDelayMs === undefined ? {} : { armDelayMs: props.armDelayMs })}
										pending={props.busy === true && props.pendingDecision === 'decline'}
										confirmState={confirmation.stateFor('declined')}
										disabled={actionsDisabled}
										onPhaseChange={onDeclinePhase}
										onConfirm={(): void => {
											if (actionsDisabled) return;
											confirmation.selectAction('declined');
											props.onDecide(request.requestId, 'decline');
										}}
									/>
									<ArmedActionButton
										label={fullAccess ? 'Approve full access' : 'Approve admission'}
										armedLabel={armedPasskey ? 'Confirm with passkey' : 'Confirm'}
										pendingLabel="Confirming…"
										confirmedLabel="Approved"
										variant={fullAccess ? 'warning' : 'positive'}
										armedVariant={fullAccess ? 'warning-solid' : 'positive-solid'}
										tone="positive"
										size="sm"
										icon={<CheckIcon className="size-3.5" aria-hidden="true" />}
										armedIcon={
											armedPasskey ? (
												<KeyRoundIcon className="size-3.5" aria-hidden="true" />
											) : (
												<CheckIcon className="size-3.5" aria-hidden="true" />
											)
										}
										{...(props.armDelayMs === undefined ? {} : { armDelayMs: props.armDelayMs })}
										pending={props.busy === true && props.pendingDecision === 'approve'}
										confirmState={confirmation.stateFor('approved')}
										disabled={actionsDisabled}
										onPhaseChange={onApprovePhase}
										onConfirm={(): void => {
											if (actionsDisabled) return;
											confirmation.selectAction('approved');
											props.onDecide(request.requestId, 'approve');
										}}
									/>
								</div>
							</div>
						) : (
							<div className="flex flex-nowrap items-center justify-end gap-2 border-t border-border-subtle pt-3">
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
										props.onDecide(request.requestId, 'decline');
									}}
								>
									<XIcon className="size-3.5" aria-hidden="true" />
									<span>Decline</span>
								</ConfirmActionButton>
								<ConfirmActionButton
									type="button"
									size="sm"
									variant={fullAccess ? 'warning' : 'positive'}
									state={confirmation.stateFor('approved')}
									confirmedLabel="Approved"
									disabled={actionsDisabled}
									onClick={(): void => {
										if (actionsDisabled) return;
										confirmation.selectAction('approved');
										props.onDecide(request.requestId, 'approve');
									}}
								>
									<CheckIcon className="size-3.5" aria-hidden="true" />
									<span>{fullAccess ? 'Approve full access' : 'Approve admission'}</span>
								</ConfirmActionButton>
							</div>
						)
					) : null}
				</div>
			</ApprovalCardDetails>
		</ApprovalCardSurface>
	);
}
