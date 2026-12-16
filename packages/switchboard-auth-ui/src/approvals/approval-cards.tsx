import { Badge, type BadgeProps } from '@agent-collaboration/switchboard-ui/ui/badge';
import { ConfirmActionButton } from '@agent-collaboration/switchboard-ui/ui/confirm-action-button';
import { DestructiveConfirmDialog } from '@agent-collaboration/switchboard-ui/ui/destructive-confirm-dialog';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@agent-collaboration/switchboard-ui/ui/dropdown-menu';
import {
	CheckCircle2Icon,
	CheckIcon,
	ChevronDownIcon,
	ClockIcon,
	LayersIcon,
	ShieldAlertIcon,
	SquareIcon,
	TerminalIcon,
	XCircleIcon,
	XIcon,
} from 'lucide-react';
import { useState, type ReactElement } from 'react';

import {
	ApprovalCardDetails,
	ApprovalCardSurface,
	approvalOutcomeLabel,
	decidedWorkspaceLabelClass,
	type ApprovalDetailsInteraction,
} from './approval-card-details';
import {
	ApprovalOriginBadges,
	OptionLifetimeBadge,
	OptionLifetimeWarningBadge,
} from './approval-request-badges';
import {
	formatOptionLifetime,
	isTerminalApprovalStatus,
	type ApprovalRequestRecord,
	type ApprovalRequestStatus,
	type OptionEffect,
	type OptionLifetime,
	type RetainedOptionStorage,
} from './approval-schema';
import { useApprovalConfirmation } from './use-approval-confirmation';

type ProviderApprovalRecord = Extract<ApprovalRequestRecord, { readonly kind: 'providerApproval' }>;

function assertNever(value: never): never {
	throw new Error(`Unhandled approval status: ${JSON.stringify(value)}`);
}

function formatApprovalStatusVariant(
	status: ApprovalRequestStatus,
): NonNullable<BadgeProps['variant']> {
	switch (status) {
		case 'waiting':
			return 'warning';
		case 'decided':
			return 'positive';
		case 'denied':
		case 'declined':
		case 'aborted':
			return 'destructive';
		case 'expired':
		case 'timedOut':
		case 'cancelled':
			return 'neutral';
		default:
			return assertNever(status);
	}
}

export interface ProviderApprovalCardProps extends ApprovalDetailsInteraction {
	readonly request: ProviderApprovalRecord;
	readonly onSelectOption: (requestId: string, optionId: number, effect: OptionEffect) => void;
	/** True while a decision for this request is in flight: every action is disabled. */
	readonly busy?: boolean;
	readonly onSelectWorkspace?: (workspaceId: string) => void;
}

export function ProviderApprovalCard(props: ProviderApprovalCardProps): ReactElement {
	const { request } = props;
	const isTerminal = isTerminalApprovalStatus(request.status);
	const isLocked = isTerminal || props.busy === true;
	const confirmation = useApprovalConfirmation({
		requestId: request.requestId,
		isDecided: isTerminal,
		decidedAction: request.chosenOptionId,
		collapseDelayMs: props.collapseDelayMs,
	});
	const workspaceId = request.workspaceId;
	const onSelectWorkspace =
		workspaceId === undefined || props.onSelectWorkspace === undefined
			? undefined
			: (): void => props.onSelectWorkspace?.(workspaceId);

	const pane = props.surface === 'pane';
	const settled = isTerminal && confirmation.confirmedAction === undefined;
	const outcomeLabel = approvalOutcomeLabel(request);
	const statusText = isTerminal ? outcomeLabel : 'Tool Approval';

	const allowOptions = request.offer.options.filter((option) => option.effect === 'allow');
	const primaryAllow =
		allowOptions.find((option) => option.lasts.kind === 'thisRequest') ?? allowOptions[0];
	const timedAllow = allowOptions.find(
		(option) => option.id !== primaryAllow?.id && option.lasts.kind === 'forDuration',
	);
	const extraAllows = allowOptions.filter(
		(option) => option.id !== primaryAllow?.id && option.id !== timedAllow?.id,
	);
	const declineOption = request.offer.options.find((option) => option.effect === 'decline');
	const abortOption = request.offer.options.find((option) => option.effect === 'abort');
	const confirmedExtraAllow = extraAllows.find(
		(option) => option.id === confirmation.confirmedAction,
	);

	function lifetimeLabel(lasts: OptionLifetime): string {
		if (pane && lasts.kind === 'notVerified') return 'Duration unknown';
		return formatOptionLifetime(lasts).text;
	}

	const [pendingAllow, setPendingAllow] = useState<{
		readonly requestId: string;
		readonly optionId: number;
		readonly subject: string;
		readonly kept: RetainedOptionStorage;
	} | null>(null);
	const subject = request.offer.subject ?? request.offer.title;
	const pendingOption = request.offer.options.find(
		(option) => option.id === pendingAllow?.optionId,
	);
	if (
		pendingAllow !== null &&
		(isLocked ||
			pendingAllow.requestId !== request.requestId ||
			pendingAllow.subject !== subject ||
			pendingOption?.effect !== 'allow' ||
			pendingOption.lasts.kind !== 'keptUntilChanged' ||
			pendingOption.lasts.kept !== pendingAllow.kept)
	) {
		setPendingAllow(null);
	}
	function submitOption(optionId: number, effect: OptionEffect): void {
		if (isLocked) return;
		confirmation.selectAction(optionId);
		props.onSelectOption(request.requestId, optionId, effect);
	}
	function handleSelect(optionId: number, effect: OptionEffect): void {
		if (isLocked) return;
		const option = request.offer.options.find((candidate) => candidate.id === optionId);
		if (effect === 'allow' && option?.lasts.kind === 'keptUntilChanged') {
			setPendingAllow({ requestId: request.requestId, optionId, subject, kept: option.lasts.kept });
			return;
		}
		submitOption(optionId, effect);
	}

	const statusVariant =
		statusText === 'Declined' || statusText === 'Aborted'
			? 'destructive'
			: formatApprovalStatusVariant(request.status);
	const StatusIcon = !isTerminal
		? ShieldAlertIcon
		: statusVariant === 'positive'
			? CheckCircle2Icon
			: statusVariant === 'destructive'
				? XCircleIcon
				: ClockIcon;
	const statusBadge = (
		<Badge variant={statusVariant}>
			<StatusIcon className="size-3.5" aria-hidden="true" />
			<span>{statusText}</span>
		</Badge>
	);
	return (
		<ApprovalCardSurface
			surface={props.surface}
			data-sb-approval-card={request.requestId}
			data-sb-approval-kind="providerApproval"
			data-sb-approval-status={request.status}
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
								outcomeLabel,
								status: statusBadge,
								workspace:
									request.workspace === undefined ? null : (
										<Badge variant="info" mono>
											<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
											<span
												className={decidedWorkspaceLabelClass(props.keepDecidedExpanded)}
												title={request.workspace}
											>
												{request.workspace}
											</span>
										</Badge>
									),
								decidedAt: request.decidedAt,
								summary: request.offer.title,
							}
						: undefined
				}
				waitingHeader={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex flex-wrap items-center gap-1.5">
							{statusBadge}
							<ApprovalOriginBadges
								workspace={request.workspace}
								onSelectWorkspace={onSelectWorkspace}
								originKind={request.originKind}
								machineId={request.machineId}
							/>
						</div>
						<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
					</div>
				}
			>
				<div className={pane ? 'flex flex-col gap-4' : 'flex flex-col gap-3.5 pt-3.5'}>
					{!pane && isTerminal && confirmation.collapsePhase !== 'confirming' ? (
						<ApprovalOriginBadges
							workspace={undefined}
							originKind={request.originKind}
							machineId={request.machineId}
						/>
					) : null}
					<div className="flex flex-col gap-1.5">
						<div className="text-base font-semibold tracking-tight text-foreground">
							{request.offer.title}
						</div>
						{props.metaLine}
						{request.offer.description !== undefined ? (
							<p className="text-sm text-muted-foreground">{request.offer.description}</p>
						) : null}
					</div>

					{request.offer.subject !== undefined ? (
						<div className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
							<div className="flex items-center gap-2 px-3.5 py-2 text-faint-foreground">
								<TerminalIcon className="size-3.5 shrink-0" aria-hidden="true" />
								<span>Target</span>
							</div>
							<pre
								data-sb-approval-command=""
								className="m-0 max-h-60 overflow-y-auto px-3.5 py-2.5 text-left font-mono text-xs whitespace-pre-wrap break-all text-foreground"
							>
								{request.offer.subject}
							</pre>
						</div>
					) : null}

					{extraAllows.length > 0 ? (
						<div className="flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-input/60 px-3 py-2 text-xs">
							<span className="font-medium text-faint-foreground">
								{pane ? 'Other ways to allow' : 'Additional allow scopes'}
							</span>
							<div className="flex flex-col gap-1.5">
								{extraAllows.map((option) => (
									<div
										key={option.id}
										className="flex flex-wrap items-center justify-between gap-2 text-xs"
									>
										<span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
											<span className="truncate">{lifetimeLabel(option.lasts)}</span>
										</span>
										<OptionLifetimeWarningBadge lasts={option.lasts} />
									</div>
								))}
							</div>
						</div>
					) : primaryAllow !== undefined ? (
						<div className="flex flex-wrap items-center gap-1.5">
							<OptionLifetimeBadge lasts={primaryAllow.lasts} />
						</div>
					) : null}

					{settled && !pane && !props.keepDecidedExpanded ? (
						<p className="text-xs wrap-anywhere text-muted-foreground">
							Decision receipt ·{' '}
							{request.offer.options.find((option) => option.id === request.chosenOptionId)
								?.label ?? statusText}{' '}
							· <span className="font-mono">{request.requestId}</span>
						</p>
					) : null}
					{!settled ? (
						<div
							className={
								pane
									? 'flex flex-nowrap items-center justify-between gap-1.5 overflow-x-auto border-t border-border-subtle pt-3'
									: 'flex flex-wrap items-center justify-between gap-3 pt-0.5'
							}
						>
							<div className="flex items-center gap-2">
								{abortOption !== undefined ? (
									<ConfirmActionButton
										type="button"
										size="sm"
										variant="destructive"
										tone="destructive"
										state={confirmation.stateFor(abortOption.id)}
										confirmedLabel="Aborted"
										aria-keyshortcuts={String(abortOption.id)}
										disabled={isLocked}
										onClick={(): void => {
											handleSelect(abortOption.id, abortOption.effect);
										}}
									>
										<SquareIcon
											className={
												pane ? 'hidden size-3 fill-current @lg:block' : 'size-3 fill-current'
											}
											aria-hidden="true"
										/>
										<span>{abortOption.label}</span>
									</ConfirmActionButton>
								) : null}
							</div>

							<div
								className={
									pane
										? 'flex flex-nowrap items-center justify-end gap-1.5'
										: 'flex flex-wrap items-center justify-end gap-2'
								}
							>
								{declineOption !== undefined ? (
									<ConfirmActionButton
										type="button"
										size="sm"
										variant="destructive-outline"
										tone="destructive"
										state={confirmation.stateFor(declineOption.id)}
										confirmedLabel="Declined"
										aria-keyshortcuts={String(declineOption.id)}
										disabled={isLocked}
										onClick={(): void => {
											handleSelect(declineOption.id, declineOption.effect);
										}}
									>
										<XIcon
											className={pane ? 'hidden size-3.5 @lg:block' : 'size-3.5'}
											aria-hidden="true"
										/>
										<span>{declineOption.label}</span>
									</ConfirmActionButton>
								) : null}

								{timedAllow !== undefined ? (
									<ConfirmActionButton
										type="button"
										size="sm"
										variant="positive-outline"
										tone="positive"
										state={confirmation.stateFor(timedAllow.id)}
										confirmedLabel="Allowed"
										aria-keyshortcuts={String(timedAllow.id)}
										disabled={isLocked}
										onClick={(): void => {
											handleSelect(timedAllow.id, timedAllow.effect);
										}}
									>
										<ClockIcon
											className={pane ? 'hidden size-3.5 @lg:block' : 'size-3.5'}
											aria-hidden="true"
										/>
										<span>{timedAllow.label}</span>
										<OptionLifetimeWarningBadge lasts={timedAllow.lasts} />
									</ConfirmActionButton>
								) : null}

								{primaryAllow !== undefined ? (
									<div className="inline-flex items-stretch">
										<ConfirmActionButton
											type="button"
											size="sm"
											variant="positive"
											state={confirmation.stateFor(confirmedExtraAllow?.id ?? primaryAllow.id)}
											confirmedLabel="Allowed"
											aria-keyshortcuts={String(primaryAllow.id)}
											disabled={isLocked}
											onClick={(): void => {
												handleSelect(primaryAllow.id, primaryAllow.effect);
											}}
											shape={
												extraAllows.length > 0 && confirmation.confirmedAction === undefined
													? 'split-left'
													: 'default'
											}
										>
											<CheckIcon
												className={pane ? 'hidden size-3.5 @lg:block' : 'size-3.5'}
												aria-hidden="true"
											/>
											<span>{primaryAllow.label}</span>
											<OptionLifetimeWarningBadge lasts={primaryAllow.lasts} />
										</ConfirmActionButton>
										{extraAllows.length > 0 ? (
											<DropdownMenu>
												<DropdownMenuTrigger
													variant="positive-split"
													data-confirm-state={
														confirmation.confirmedAction === undefined ? undefined : 'sibling'
													}
													aria-hidden={
														confirmation.confirmedAction === undefined ? undefined : true
													}
													disabled={isLocked}
													aria-label="More allow scopes"
												>
													<ChevronDownIcon className="size-3.5" aria-hidden="true" />
												</DropdownMenuTrigger>
												<DropdownMenuContent side="bottom" align="end" width="wide">
													{extraAllows.map((option) => (
														<DropdownMenuItem
															key={option.id}
															layout="stacked"
															aria-keyshortcuts={String(option.id)}
															onClick={(): void => {
																handleSelect(option.id, option.effect);
															}}
														>
															<div className="flex w-full items-center justify-between gap-2">
																<span className="font-medium text-foreground">{option.label}</span>
																<OptionLifetimeWarningBadge lasts={option.lasts} />
															</div>
															<span className="text-xs text-faint-foreground">
																{lifetimeLabel(option.lasts)}
															</span>
														</DropdownMenuItem>
													))}
												</DropdownMenuContent>
											</DropdownMenu>
										) : null}
									</div>
								) : null}
							</div>
						</div>
					) : null}
				</div>
			</ApprovalCardDetails>
			{pendingAllow === null ? null : (
				<DestructiveConfirmDialog
					open
					severity="warning"
					title="Allow until changed?"
					summary="This permission will outlast the current request."
					target={{
						label: request.offer.title,
						metadata: [
							{ label: 'Command', value: pendingAllow.subject, mono: true },
							{
								label: 'Saved in',
								value: pendingAllow.kept === 'agentRulesFile' ? 'Rules file' : 'Settings file',
							},
						],
					}}
					consequences={[
						'The agent saves this permission.',
						'Matching requests can run without asking you again.',
					]}
					reversibility="Remove the permission from the agent’s file to require approval again."
					confirmIcon={<ShieldAlertIcon className="size-3.5" aria-hidden="true" />}
					confirmLabel="Allow persistently"
					disabled={isLocked}
					onOpenChange={(open: boolean): void => {
						if (!open) setPendingAllow(null);
					}}
					onConfirm={(): void => submitOption(pendingAllow.optionId, 'allow')}
				/>
			)}
		</ApprovalCardSurface>
	);
}
