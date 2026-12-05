import { Badge, type BadgeProps } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@agent-collaboration/switchboard-ui/ui/dropdown-menu';
import {
	CheckIcon,
	ChevronDownIcon,
	ClockIcon,
	FolderIcon,
	HashIcon,
	OctagonXIcon,
	ShieldAlertIcon,
	TerminalIcon,
	XIcon,
	ZapIcon,
} from 'lucide-react';
import type { ReactElement } from 'react';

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
	type UnprovenCallDecision,
} from './approval-schema';

type ProviderApprovalRecord = Extract<ApprovalRequestRecord, { readonly kind: 'providerApproval' }>;
type UnprovenCallRecord = Extract<ApprovalRequestRecord, { readonly kind: 'unprovenCall' }>;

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

export interface ProviderApprovalCardProps {
	readonly request: ProviderApprovalRecord;
	readonly onSelectOption: (requestId: string, optionId: number, effect: OptionEffect) => void;
	/** True while a decision for this request is in flight: every action is disabled. */
	readonly busy?: boolean;
}

export function ProviderApprovalCard(props: ProviderApprovalCardProps): ReactElement {
	const { request } = props;
	const isTerminal = isTerminalApprovalStatus(request.status);
	const isLocked = isTerminal || props.busy === true;
	const statusVariant = formatApprovalStatusVariant(request.status);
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

	const handleSelect = (optionId: number, effect: OptionEffect): void => {
		if (isLocked) return;
		props.onSelectOption(request.requestId, optionId, effect);
	};

	return (
		<Card
			emphasis="strong"
			padding="md"
			data-sb-approval-card={request.requestId}
			data-sb-approval-kind="providerApproval"
			data-sb-approval-status={request.status}
		>
			<div className="flex flex-col gap-3.5">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-1.5">
						<Badge variant={statusVariant}>
							<ShieldAlertIcon className="size-3.5" aria-hidden="true" />
							<span>{statusText}</span>
						</Badge>
						<ApprovalOriginBadges
							workspace={request.workspace}
							originKind={request.originKind}
							machineId={request.machineId}
						/>
					</div>
					<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
				</div>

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

				<div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
					<div className="flex items-center gap-2">
						{abortOption !== undefined ? (
							<Button
								type="button"
								size="sm"
								variant="ghost-destructive"
								aria-keyshortcuts={String(abortOption.id)}
								disabled={isLocked}
								onClick={(): void => {
									handleSelect(abortOption.id, abortOption.effect);
								}}
							>
								<OctagonXIcon className="size-3.5" aria-hidden="true" />
								<span>
									{request.chosenOptionId === abortOption.id
										? `✓ ${abortOption.label}`
										: abortOption.label}
								</span>
							</Button>
						) : null}
					</div>

					<div className="flex flex-wrap items-center justify-end gap-2">
						{declineOption !== undefined ? (
							<Button
								type="button"
								size="sm"
								variant="destructive"
								aria-keyshortcuts={String(declineOption.id)}
								disabled={isLocked}
								onClick={(): void => {
									handleSelect(declineOption.id, declineOption.effect);
								}}
							>
								<XIcon className="size-3.5" aria-hidden="true" />
								<span>
									{request.chosenOptionId === declineOption.id
										? `✓ ${declineOption.label}`
										: declineOption.label}
								</span>
							</Button>
						) : null}

						{timedAllow !== undefined ? (
							<Button
								type="button"
								size="sm"
								variant="secondary"
								aria-keyshortcuts={String(timedAllow.id)}
								disabled={isLocked}
								onClick={(): void => {
									handleSelect(timedAllow.id, timedAllow.effect);
								}}
							>
								<ClockIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
								<span>
									{request.chosenOptionId === timedAllow.id
										? `✓ ${timedAllow.label}`
										: timedAllow.label}
								</span>
								<OptionLifetimeWarningBadge lasts={timedAllow.lasts} />
							</Button>
						) : null}

						{primaryAllow !== undefined ? (
							<div className="inline-flex h-8 items-stretch divide-x divide-positive-border overflow-hidden rounded-md border border-positive-border bg-positive-tint">
								<button
									type="button"
									aria-keyshortcuts={String(primaryAllow.id)}
									disabled={isLocked}
									onClick={(): void => {
										handleSelect(primaryAllow.id, primaryAllow.effect);
									}}
									className="inline-flex cursor-pointer items-center gap-1.5 px-3 text-xs font-semibold text-positive transition-colors outline-none hover:bg-positive/20 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
								>
									<CheckIcon className="size-3.5" aria-hidden="true" />
									<span>{primaryAllow.label}</span>
									<OptionLifetimeWarningBadge lasts={primaryAllow.lasts} />
								</button>
								{extraAllows.length > 0 ? (
									<DropdownMenu>
										<DropdownMenuTrigger
											variant="positive-split"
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
			</div>
		</Card>
	);
}

export interface UnprovenCallCardProps {
	readonly request: UnprovenCallRecord;
	readonly onDecide: (requestId: string, decision: UnprovenCallDecision) => void;
	/**
	 * Offers Abort beside Allow and Decline (default `true`). Central's unproven calls offer only
	 * Allow and Decline, so its live inbox passes `false`.
	 */
	readonly allowAbort?: boolean;
	/** True while a decision for this request is in flight: every action is disabled. */
	readonly busy?: boolean;
}

function formatUnprovenCallStatusLabel(request: UnprovenCallRecord): string {
	switch (request.status) {
		case 'waiting':
			return 'Unproven Call';
		case 'decided':
			if (request.decision === 'abort') return 'Aborted';
			if (request.decision === 'decline') return 'Declined';
			// Someone else decided and the reader is not told which way.
			if (request.decision === undefined) return 'Decided';
			return 'Allowed';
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
			return assertNever(request.status);
	}
}

export function UnprovenCallCard(props: UnprovenCallCardProps): ReactElement {
	const { request } = props;
	const op = request.offer.operation;
	const isTerminal = isTerminalApprovalStatus(request.status);
	const isLocked = isTerminal || props.busy === true;
	const statusVariant = formatApprovalStatusVariant(request.status);

	const handleDecide = (decision: UnprovenCallDecision): void => {
		if (isLocked) return;
		props.onDecide(request.requestId, decision);
	};

	return (
		<Card
			emphasis="strong"
			padding="md"
			data-sb-approval-card={request.requestId}
			data-sb-approval-kind="unprovenCall"
			data-sb-approval-status={request.status}
		>
			<div className="flex flex-col gap-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-1.5">
						<Badge variant={statusVariant}>
							<ZapIcon className="size-3.5" aria-hidden="true" />
							<span>{formatUnprovenCallStatusLabel(request)}</span>
						</Badge>
						<ApprovalOriginBadges
							workspace={request.workspace}
							originKind={request.originKind}
							machineId={request.machineId}
						/>
					</div>
					<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
				</div>

				<div className="flex flex-col gap-1.5">
					<div className="text-base font-semibold tracking-tight text-foreground">
						{op.kind === 'startSession' ? `Start ${op.agentProgram} session` : 'End session'}
					</div>
					<p className="text-sm text-muted-foreground">
						Held on your Mac until you allow or decline this request.
					</p>
				</div>

				{op.kind === 'startSession' ? (
					<div className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
						<div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
							<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
								<FolderIcon className="size-3.5" aria-hidden="true" />
								<span>Folder</span>
							</span>
							<span className="min-w-0 truncate text-right font-mono text-foreground">
								{op.workingFolder}
							</span>
						</div>
						<div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
							<span className="shrink-0 text-faint-foreground">Mode</span>
							<span className="font-mono text-foreground">{op.mode}</span>
						</div>
					</div>
				) : (
					<div className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
						<div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
							<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
								<HashIcon className="size-3.5" aria-hidden="true" />
								<span>Session</span>
							</span>
							<span className="min-w-0 truncate text-right font-mono text-foreground">
								{op.sessionId}
							</span>
						</div>
					</div>
				)}

				<div className="flex flex-wrap items-center justify-between gap-2">
					<span className="text-xs text-faint-foreground">This request only</span>
					<div className="ml-auto flex flex-wrap items-center justify-end gap-2">
						{props.allowAbort === false ? null : (
							<Button
								type="button"
								size="sm"
								variant="ghost-destructive"
								disabled={isLocked}
								onClick={(): void => {
									handleDecide('abort');
								}}
							>
								<OctagonXIcon className="size-3.5" aria-hidden="true" />
								<span>Abort</span>
							</Button>
						)}
						<Button
							type="button"
							size="sm"
							variant="destructive"
							disabled={isLocked}
							onClick={(): void => {
								handleDecide('decline');
							}}
						>
							<XIcon className="size-3.5" aria-hidden="true" />
							<span>Decline</span>
						</Button>
						<Button
							type="button"
							size="sm"
							variant="positive"
							disabled={isLocked}
							onClick={(): void => {
								handleDecide('allow');
							}}
						>
							<CheckIcon className="size-3.5" aria-hidden="true" />
							<span>Allow</span>
						</Button>
					</div>
				</div>
			</div>
		</Card>
	);
}
