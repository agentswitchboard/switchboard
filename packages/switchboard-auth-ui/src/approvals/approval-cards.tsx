import { Badge, type BadgeProps } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { ConfirmActionButton } from '@agent-collaboration/switchboard-ui/ui/confirm-action-button';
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
	OctagonXIcon,
	ShieldAlertIcon,
	TerminalIcon,
	XCircleIcon,
	XIcon,
} from 'lucide-react';
import type { ReactElement } from 'react';

import { ApprovalCardDetails, type ApprovalDetailsInteraction } from './approval-card-details';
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

/** How a decided approval reads: by the chosen option's effect, or only "Decided" when unknown. */
function formatDecidedApprovalLabel(request: ProviderApprovalRecord): string {
	const chosen = request.offer.options.find((option) => option.id === request.chosenOptionId);
	// Someone else decided and the reader is not told which option.
	if (chosen === undefined) return 'Decided';
	switch (chosen.effect) {
		case 'allow':
			return 'Allowed';
		case 'decline':
			return 'Declined';
		case 'abort':
			return 'Aborted';
		default:
			return assertNever(chosen.effect);
	}
}

function formatProviderApprovalStatusLabel(request: ProviderApprovalRecord): string {
	const status = request.status;
	switch (status) {
		case 'waiting':
			return 'Tool Approval';
		case 'decided':
			return formatDecidedApprovalLabel(request);
		case 'denied':
			return 'Denied';
		case 'declined':
			return 'Declined';
		case 'aborted':
			return 'Aborted';
		case 'expired':
			return 'Expired';
		case 'timedOut':
			return 'Timed out';
		case 'cancelled':
			return 'Cancelled';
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

	const statusText = formatProviderApprovalStatusLabel(request);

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

	const handleSelect = (optionId: number, effect: OptionEffect): void => {
		if (isLocked) return;
		confirmation.selectAction(optionId);
		props.onSelectOption(request.requestId, optionId, effect);
	};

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
		<Card
			emphasis="strong"
			padding="md"
			data-sb-approval-card={request.requestId}
			data-sb-approval-kind="providerApproval"
			data-sb-approval-status={request.status}
		>
			<ApprovalCardDetails
				key={request.requestId}
				requestId={request.requestId}
				detailsExpanded={props.detailsExpanded}
				onDetailsExpandedChange={props.onDetailsExpandedChange}
				collapsePhase={confirmation.collapsePhase}
				decided={
					isTerminal
						? {
								status: statusBadge,
								workspace:
									request.workspace === undefined ? null : (
										<Badge variant="neutral" mono>
											<span className="max-w-16 truncate @sm:max-w-36" title={request.workspace}>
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
				<div className="flex flex-col gap-3.5 pt-3.5">
					{isTerminal && confirmation.collapsePhase !== 'confirming' ? (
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
						{request.offer.description !== undefined ? (
							<p className="text-sm text-muted-foreground">{request.offer.description}</p>
						) : null}
					</div>

					{request.offer.subject !== undefined ? (
						<div className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
							<div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
								<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
									<TerminalIcon className="size-3.5" aria-hidden="true" />
									<span>Command</span>
								</span>
								<span className="min-w-0 truncate text-right font-mono text-foreground">
									{request.offer.subject}
								</span>
							</div>
						</div>
					) : null}

					{extraAllows.length > 0 ? (
						<div className="flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-input/60 px-3 py-2 text-xs">
							<span className="font-medium text-faint-foreground">Additional allow scopes</span>
							<div className="flex flex-col gap-1.5">
								{extraAllows.map((option) => (
									<div
										key={option.id}
										className="flex flex-wrap items-center justify-between gap-2 text-xs"
									>
										<span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
											<span className="truncate">{formatOptionLifetime(option.lasts).text}</span>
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

					{isTerminal && confirmation.confirmedAction === undefined ? (
						<p className="text-xs wrap-anywhere text-muted-foreground">
							Decision receipt ·{' '}
							{request.offer.options.find((option) => option.id === request.chosenOptionId)
								?.label ?? statusText}{' '}
							· <span className="font-mono">{request.requestId}</span>
						</p>
					) : (
						<div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
							<div className="flex items-center gap-2">
								{abortOption !== undefined ? (
									<ConfirmActionButton
										type="button"
										size="sm"
										variant="ghost-destructive"
										tone="destructive"
										state={confirmation.stateFor(abortOption.id)}
										confirmedLabel="Aborted"
										aria-keyshortcuts={String(abortOption.id)}
										disabled={isLocked}
										onClick={(): void => {
											handleSelect(abortOption.id, abortOption.effect);
										}}
									>
										<OctagonXIcon className="size-3.5" aria-hidden="true" />
										<span>{abortOption.label}</span>
									</ConfirmActionButton>
								) : null}
							</div>

							<div className="flex flex-wrap items-center justify-end gap-2">
								{declineOption !== undefined ? (
									<ConfirmActionButton
										type="button"
										size="sm"
										variant="destructive"
										tone="destructive"
										state={confirmation.stateFor(declineOption.id)}
										confirmedLabel="Declined"
										aria-keyshortcuts={String(declineOption.id)}
										disabled={isLocked}
										onClick={(): void => {
											handleSelect(declineOption.id, declineOption.effect);
										}}
									>
										<XIcon className="size-3.5" aria-hidden="true" />
										<span>{declineOption.label}</span>
									</ConfirmActionButton>
								) : null}

								{timedAllow !== undefined ? (
									<ConfirmActionButton
										type="button"
										size="sm"
										variant="secondary"
										state={confirmation.stateFor(timedAllow.id)}
										confirmedLabel="Allowed"
										aria-keyshortcuts={String(timedAllow.id)}
										disabled={isLocked}
										onClick={(): void => {
											handleSelect(timedAllow.id, timedAllow.effect);
										}}
									>
										<ClockIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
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
											className={
												extraAllows.length > 0 && confirmation.confirmedAction === undefined
													? 'rounded-r-none'
													: undefined
											}
										>
											<CheckIcon className="size-3.5" aria-hidden="true" />
											<span>{primaryAllow.label}</span>
											<OptionLifetimeWarningBadge lasts={primaryAllow.lasts} />
										</ConfirmActionButton>
										{extraAllows.length > 0 ? (
											<DropdownMenu>
												<DropdownMenuTrigger
													variant="positive-split"
													className="rounded-r-md border-y border-r border-positive-border bg-positive-tint"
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
																{formatOptionLifetime(option.lasts).text}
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
					)}
				</div>
			</ApprovalCardDetails>
		</Card>
	);
}
