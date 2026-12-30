import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { ConfirmActionButton } from '@agent-collaboration/switchboard-ui/ui/confirm-action-button';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { cn } from 'cn';
import {
	ArrowRightIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	LockIcon,
	PlugIcon,
	RefreshCwIcon,
	XIcon,
} from 'lucide-react';
import { useId, useMemo, useState, type ReactElement, type ReactNode } from 'react';

import { FilterableWorkspaceBadge } from './approval-request-badges';
import { SESSION_ACTION_STATUS_PRESENTATION } from './approval-status-presentation';
import type {
	PortalApprovalCardRecord,
	PortalApprovalDecision,
	PortalArgumentsState,
} from './portal-approval-schema';
import { formatArgumentsSize, summarizePortalArguments } from './portal-arguments-summary';
import { OnlyYouBadge, PortalBadge } from './portal-badge';
import { useApprovalConfirmation } from './use-approval-confirmation';
import { visibleLiteralText } from './visible-literal-text';

export interface PortalApprovalCardProps {
	readonly request: PortalApprovalCardRecord;
	/** The caller loads the arguments; the card only shows how that stands. */
	readonly argumentsState: PortalArgumentsState;
	readonly onRetryArguments: () => void;
	/** True while a decision for this request is in flight. */
	readonly busy?: boolean;
	readonly collapseDelayMs?: number | undefined;
	readonly onSelectWorkspace?: ((workspaceId: string) => void) | undefined;
	readonly onDecide: (requestId: string, decision: PortalApprovalDecision) => void;
}

const accountWords = {
	personal: 'Personal · Only you can decide',
	shared: 'Shared account',
	workspace: 'Workspace account',
} as const satisfies Readonly<Record<PortalApprovalCardRecord['account'], string>>;

const stepHeadingTones = {
	neutral: 'text-faint-foreground',
	personal: 'text-warning',
	portal: 'text-portal-text',
} as const;

/** One step of the call. Its box shows only where the steps stand side by side. */
function PortalStep(props: {
	readonly step: 'caller' | 'account' | 'tool';
	readonly tone: keyof typeof stepHeadingTones;
	readonly icon?: ReactNode;
	readonly heading: string;
	readonly primary: string;
	readonly monospace?: boolean;
	readonly secondary: string | null;
}): ReactElement {
	const personal = props.tone === 'personal';
	return (
		<div
			data-portal-step={props.step}
			data-portal-personal={personal ? 'true' : undefined}
			className="portal-step"
		>
			<span aria-hidden="true" className="portal-step-marker" />
			<div className="portal-step-box">
				<p
					className={cn(
						'flex items-center gap-1 text-xs font-semibold',
						stepHeadingTones[props.tone],
					)}
				>
					{props.icon}
					<span className="uppercase">{props.heading}</span>
				</p>
				<div className="portal-step-text">
					{/* Whole, on as many lines as it needs: this is what the person decides on. */}
					<span
						data-portal-step-primary=""
						className={cn(
							'min-w-0 text-sm font-semibold wrap-anywhere',
							props.monospace === true && 'font-mono',
							props.tone === 'portal' ? 'text-portal-text' : 'text-foreground',
						)}
					>
						{visibleLiteralText(props.primary)}
					</span>
					{props.secondary === null ? null : (
						<span
							className={cn(
								'min-w-0 text-xs wrap-anywhere',
								personal ? 'text-warning' : 'text-muted-foreground',
							)}
						>
							{visibleLiteralText(props.secondary)}
						</span>
					)}
				</div>
			</div>
		</div>
	);
}

function StepArrow(): ReactElement {
	return (
		<span aria-hidden="true" className="portal-step-arrow">
			<ArrowRightIcon className="size-4 text-portal-accent" />
		</span>
	);
}

/** The whole arguments: one line first, and every character of them on one tap. */
function CompleteArguments(props: {
	readonly rawJson: string;
	readonly totalBytes: number;
}): ReactElement {
	const { rawJson, totalBytes } = props;
	const jsonId = useId();
	const [expanded, setExpanded] = useState(false);
	const summary = useMemo(() => summarizePortalArguments(rawJson), [rawJson]);
	const ChevronIcon = expanded ? ChevronUpIcon : ChevronDownIcon;
	return (
		<div className="flex min-w-0 flex-col rounded-lg border border-border-subtle bg-input">
			<div className="flex min-w-0 items-center justify-between gap-2 py-1 pr-1.5 pl-3.5 sm:py-1.5">
				<h3 className="min-w-0 truncate text-xs text-faint-foreground">
					Arguments <span aria-hidden="true">·</span>{' '}
					<span data-sb-portal-arguments-size="">{formatArgumentsSize(totalBytes)}</span>
				</h3>
				<Button
					type="button"
					variant="ghost"
					size="xs"
					phoneHitbox
					aria-expanded={expanded}
					aria-controls={jsonId}
					onClick={(): void => setExpanded(!expanded)}
				>
					{expanded ? 'Hide JSON' : 'Show JSON'}
					<ChevronIcon aria-hidden="true" />
				</Button>
			</div>
			<div id={jsonId} className="min-w-0 border-t border-border-subtle px-3.5 py-2 sm:py-2.5">
				{expanded ? (
					<pre
						tabIndex={0}
						aria-label="Full arguments JSON"
						data-sb-portal-arguments-json=""
						className="max-h-96 min-w-0 overflow-y-auto rounded-sm font-mono text-xs break-all whitespace-pre-wrap text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						{visibleLiteralText(rawJson)}
					</pre>
				) : (
					<p
						data-sb-portal-arguments-summary=""
						className="flex min-w-0 items-baseline gap-2 font-mono text-xs text-primary-text"
					>
						<span className="min-w-0 truncate">{summary.text}</span>
						{summary.omittedFields === 0 ? null : (
							<span className="shrink-0 text-muted-foreground">
								{`+${String(summary.omittedFields)} more`}
							</span>
						)}
					</p>
				)}
			</div>
		</div>
	);
}

function PortalArguments(props: {
	readonly state: PortalArgumentsState;
	readonly noticeId: string;
	readonly waiting: boolean;
	readonly onRetry: () => void;
}): ReactElement {
	const { noticeId, state } = props;
	switch (state.kind) {
		case 'loading':
			return (
				<div
					role="status"
					aria-busy="true"
					className="flex min-w-0 flex-col rounded-lg border border-border-subtle bg-input"
				>
					{/* As tall as the folded arguments that replace it. */}
					<div className="flex min-w-0 items-center justify-between gap-2 py-1 pr-1.5 pl-3.5 sm:py-1.5">
						<span id={noticeId} className="min-w-0 truncate text-xs text-muted-foreground">
							Loading full arguments…
						</span>
						<span aria-hidden="true" className="h-7 shrink-0" />
					</div>
					<div className="min-w-0 border-t border-border-subtle px-3.5 py-2 sm:py-2.5">
						<div className="py-px">
							<Skeleton size="default" />
						</div>
					</div>
				</div>
			);
		case 'complete':
			return <CompleteArguments rawJson={state.rawJson} totalBytes={state.totalBytes} />;
		case 'expired':
			return (
				<p
					id={noticeId}
					role="status"
					className="rounded-lg border border-border-subtle bg-input px-3.5 py-2.5 text-xs text-muted-foreground"
				>
					Arguments expired and are no longer available.
				</p>
			);
		case 'error':
			return (
				<Alert variant="destructive">
					<AlertDescription>
						<span id={noticeId}>
							{props.waiting
								? 'Full arguments could not be loaded. Approval is disabled until arguments finish loading.'
								: 'Full arguments could not be loaded.'}
						</span>
						<Button type="button" size="xs" variant="secondary" phoneHitbox onClick={props.onRetry}>
							<RefreshCwIcon aria-hidden="true" />
							Retry
						</Button>
					</AlertDescription>
				</Alert>
			);
		default:
			return state satisfies never;
	}
}

/** One external tool call through the Switchboard Tool Portal: who calls, with which account, what. */
export function PortalApprovalCard(props: PortalApprovalCardProps): ReactElement {
	const { argumentsState, onSelectWorkspace, request } = props;
	const { account, requestId } = request;
	const noticeId = useId();
	const status = SESSION_ACTION_STATUS_PRESENTATION[request.status];
	const waiting = request.status === 'waiting';
	const confirmation = useApprovalConfirmation({
		requestId,
		isDecided: !waiting,
		decidedAction: request.status,
		collapseDelayMs: props.collapseDelayMs,
	});
	const settled = !waiting && confirmation.confirmedAction === undefined;
	const canDecline = waiting && props.busy !== true;
	// Folded arguments may be approved, arguments that are not here whole never.
	const canApprove = canDecline && argumentsState.kind === 'complete';
	function decide(decision: PortalApprovalDecision): void {
		if (decision === 'approve' ? !canApprove : !canDecline) return;
		confirmation.selectAction(decision === 'approve' ? 'approved' : 'declined');
		props.onDecide(requestId, decision);
	}
	return (
		<div className="relative min-w-0">
			<Card
				emphasis="strong"
				padding="md"
				data-sb-approval-card={requestId}
				data-sb-approval-kind="portalToolApproval"
				data-sb-approval-status={request.status}
				aria-busy={props.busy === true ? true : undefined}
			>
				<div className="@container flex min-w-0 flex-col gap-2.5 sm:gap-3.5">
					<h2 className="sr-only">
						{`Portal request: run ${visibleLiteralText(request.toolName)} with ${request.alias}`}
					</h2>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex min-w-0 flex-wrap items-center gap-1.5">
							<PortalBadge />
							<FilterableWorkspaceBadge
								label={request.workspace}
								title={request.workspaceId}
								onSelect={
									onSelectWorkspace === undefined
										? undefined
										: (): void => onSelectWorkspace(request.workspaceId)
								}
							/>
							{account === 'personal' ? <OnlyYouBadge /> : null}
						</div>
						{settled ? (
							<Badge variant={status.variant}>
								<status.Icon className="size-3.5" aria-hidden="true" />
								<span>{status.label}</span>
							</Badge>
						) : (
							<span className="font-mono text-xs text-faint-foreground">
								{request.expiresLabel}
							</span>
						)}
					</div>
					<div
						role="group"
						aria-label="Portal call"
						className="portal-steps rounded-lg border border-portal-rail-border bg-input p-2.5 sm:p-3"
					>
						<PortalStep
							step="caller"
							tone="neutral"
							heading="1 · Caller"
							primary={request.caller.label}
							secondary={request.caller.detail}
						/>
						<StepArrow />
						<PortalStep
							step="account"
							tone={account === 'personal' ? 'personal' : 'neutral'}
							{...(account === 'personal'
								? { icon: <LockIcon className="size-3 shrink-0" aria-hidden="true" /> }
								: {})}
							heading={account === 'personal' ? '2 · Personal' : '2 · Account'}
							primary={request.alias}
							monospace
							secondary={accountWords[account]}
						/>
						<StepArrow />
						<PortalStep
							step="tool"
							tone="portal"
							icon={<PlugIcon className="size-3 shrink-0" aria-hidden="true" />}
							heading="3 · External tool"
							primary={request.toolName}
							monospace
							secondary="Via Switchboard Tool Portal"
						/>
					</div>
					<PortalArguments
						state={argumentsState}
						noticeId={noticeId}
						waiting={waiting}
						onRetry={props.onRetryArguments}
					/>
					{settled ? (
						<p
							role="status"
							className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3 text-xs font-medium text-muted-foreground"
						>
							{request.status === 'expired' ? 'Expired · no decision' : status.label}
							{request.decidedAt === null ? null : (
								<time dateTime={request.decidedAt} className="font-mono text-faint-foreground">
									{new Date(request.decidedAt).toLocaleString()}
								</time>
							)}
						</p>
					) : (
						<div className="flex items-center gap-2 border-t border-border-subtle pt-2.5 sm:pt-3">
							<ConfirmActionButton
								type="button"
								variant="positive-solid"
								phoneHitbox
								state={confirmation.stateFor('approved')}
								confirmedLabel="Approved"
								disabled={!canApprove}
								aria-describedby={argumentsState.kind === 'complete' ? undefined : noticeId}
								onClick={(): void => decide('approve')}
							>
								<CheckIcon aria-hidden="true" />
								<span>Approve once</span>
							</ConfirmActionButton>
							<ConfirmActionButton
								type="button"
								variant="outline"
								tone="destructive"
								phoneHitbox
								state={confirmation.stateFor('declined')}
								confirmedLabel="Declined"
								disabled={!canDecline}
								onClick={(): void => decide('decline')}
							>
								<XIcon aria-hidden="true" />
								<span>Decline</span>
							</ConfirmActionButton>
						</div>
					)}
				</div>
			</Card>
			<span aria-hidden="true" className="portal-card-bar" />
		</div>
	);
}
