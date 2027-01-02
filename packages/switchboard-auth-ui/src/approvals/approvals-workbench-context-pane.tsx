import { Button, CopyableId, StatusBadge } from '@agent-collaboration/switchboard-ui';
import { resolveLivenessTone } from '@agent-collaboration/switchboard-ui/tokens';
import { cn } from 'cn';
import { ArrowRightIcon, MessageSquareIcon } from 'lucide-react';
import { useState, type ReactElement, type ReactNode } from 'react';

import { formatDisplayIdentifier } from './approval-identifier';
import type {
	ApprovalWorkbenchItem,
	ApprovalWorkbenchRelatedThread,
} from './approvals-workbench-model';
import { ApprovalWorkspaces } from './approvals-workbench-queue-pane';

const DEFAULT_EARLIER_DECISIONS_LIMIT = 5;
const UUIDV7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const RELATIVE_TIME_WINDOW_MS = 7 * DAY_MS;
const decisionTimeFormat = new Intl.DateTimeFormat(undefined, {
	dateStyle: 'medium',
	timeStyle: 'short',
});

function formatDecisionTime(ms: number, nowMs?: number): string {
	if (nowMs !== undefined) {
		const ageMs = nowMs - ms;
		if (ageMs >= 0 && ageMs < RELATIVE_TIME_WINDOW_MS) {
			if (ageMs < MINUTE_MS) return 'just now';
			if (ageMs < HOUR_MS) return `${String(Math.floor(ageMs / MINUTE_MS))}m ago`;
			if (ageMs < DAY_MS) return `${String(Math.floor(ageMs / HOUR_MS))}h ago`;
			return `${String(Math.floor(ageMs / DAY_MS))}d ago`;
		}
	}
	return decisionTimeFormat.format(new Date(ms));
}

type EarlierDecisionBadgeVariant = 'positive' | 'destructive' | 'neutral';

function earlierDecisionBadgeVariant(outcomeLabel: string): EarlierDecisionBadgeVariant {
	switch (outcomeLabel) {
		case 'Approved':
		case 'Allowed':
		case 'Answered':
			return 'positive';
		case 'Declined':
		case 'Denied':
		case 'Aborted':
			return 'destructive';
		default:
			return 'neutral';
	}
}

function earlierDecisionTimeMs(item: ApprovalWorkbenchItem): number | null {
	if (
		item.kind !== 'sessionAction' &&
		item.kind !== 'portalToolApproval' &&
		item.kind !== 'providerApproval' &&
		item.kind !== 'providerToolRequest' &&
		item.kind !== 'unknownApproval' &&
		item.kind !== 'providerQuestion'
	)
		return null;
	const raw = item.request.decidedAt;
	if (typeof raw !== 'string' || raw.length === 0) return null;
	const parsed = Date.parse(raw);
	return Number.isFinite(parsed) ? parsed : null;
}

function compareEarlierDecisions(
	left: ApprovalWorkbenchItem,
	right: ApprovalWorkbenchItem,
): number {
	const leftMs = earlierDecisionTimeMs(left);
	const rightMs = earlierDecisionTimeMs(right);
	if (leftMs !== rightMs) {
		if (leftMs === null) return 1;
		if (rightMs === null) return -1;
		return rightMs - leftMs;
	}

	if (!UUIDV7_PATTERN.test(left.requestId) || !UUIDV7_PATTERN.test(right.requestId)) return 0;
	const leftLower = left.requestId.toLowerCase();
	const rightLower = right.requestId.toLowerCase();
	return rightLower < leftLower ? -1 : rightLower > leftLower ? 1 : 0;
}

function ContextSection(props: {
	readonly title: string;
	readonly children: ReactNode;
}): ReactElement {
	return (
		<section className="flex min-w-0 flex-col gap-2.5">
			<h3 className="text-xs font-bold text-foreground">{props.title}</h3>
			{props.children}
		</section>
	);
}

function StatusDot({ online }: { readonly online: boolean }): ReactElement {
	return (
		<span
			aria-hidden="true"
			className={cn(
				'size-2 shrink-0 rounded-full',
				resolveLivenessTone(online ? 'active' : 'offline').dotClassName,
			)}
		/>
	);
}

export interface ApprovalWorkbenchContext {
	readonly online?: boolean;
	readonly machineOnline?: boolean;
	readonly relatedThread?: ApprovalWorkbenchRelatedThread;
	/** The caller supplies a destination only after resolving the session as reachable. */
	readonly onNudge?: () => void;
}

export function ApprovalsWorkbenchContextPane(
	props: ApprovalWorkbenchContext & {
		readonly item: ApprovalWorkbenchItem;
		readonly items: readonly ApprovalWorkbenchItem[];
		readonly historyUnavailable?: boolean;
		readonly historyLoading?: boolean;
		readonly nowMs?: number | undefined;
		readonly onSelectDecision?: ((requestId: string) => void) | undefined;
		readonly onSelectWorkspace: (id: string) => void;
	},
): ReactElement {
	const { item } = props;
	const [expandedForRequestId, setExpandedForRequestId] = useState<string | null>(null);
	const waiting = item.status === 'waiting';
	const requesterStatus = waiting
		? props.online === undefined
			? null
			: props.online
				? 'Online'
				: 'Offline'
		: item.outcomeLabel;
	const displayRequester = item.requester === null ? null : formatDisplayIdentifier(item.requester);
	const displayMachine =
		item.machineLabel === null ? null : formatDisplayIdentifier(item.machineLabel);
	const subtitle = [item.harness, requesterStatus].filter(Boolean).join(' · ');
	const hasInlineMachine = item.requester !== null && item.machineLabel !== null;
	const related = props.relatedThread;
	const machine = item.machineId ?? item.machineLabel;
	const earlier = props.items
		.filter(
			(other: ApprovalWorkbenchItem): boolean =>
				other.status !== 'waiting' &&
				other.requestId !== item.requestId &&
				((machine !== null && machine === (other.machineId ?? other.machineLabel)) ||
					(item.sessionId !== null && item.sessionId === other.sessionId) ||
					item.workspaces.some(({ id }) =>
						other.workspaces.some((workspace) => workspace.id === id),
					)),
		)
		.toSorted(compareEarlierDecisions);
	const showAllEarlier = expandedForRequestId === item.requestId;
	const visibleEarlier = showAllEarlier
		? earlier
		: earlier.slice(0, DEFAULT_EARLIER_DECISIONS_LIMIT);
	const hiddenEarlierCount = earlier.length - visibleEarlier.length;
	return (
		<div className="flex min-w-0 flex-col gap-5 p-3.5 text-xs text-muted-foreground">
			<ContextSection title={item.sessionId !== null ? 'Requested by' : 'Source'}>
				<div className="flex min-w-0 flex-col gap-2 rounded-lg border border-wb-border bg-wb-raised p-3">
					<div className="flex min-w-0 items-start gap-2">
						{props.online === undefined ? null : (
							<span className="mt-1.5 flex">
								<StatusDot online={props.online} />
							</span>
						)}
						<div className="min-w-0 flex-1">
							<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
								{item.requester !== null ? (
									<p
										className="min-w-0 truncate text-sm font-semibold text-foreground"
										title={item.requester}
									>
										{displayRequester}
									</p>
								) : (
									<p className="text-muted-foreground">Requester not reported</p>
								)}
								<span className="shrink-0 text-faint-foreground">
									<CopyableId id={item.requestId} label="request ID" />
								</span>
							</div>
							{subtitle.length > 0 ? (
								<p className="mt-0.5 text-xs text-muted-foreground wrap-anywhere">{subtitle}</p>
							) : null}
						</div>
						{waiting && item.sessionId !== null && props.onNudge ? (
							<Button type="button" size="xs" variant="outline" onClick={props.onNudge}>
								<MessageSquareIcon className="size-3.5" aria-hidden="true" />
								Nudge
							</Button>
						) : null}
					</div>
					{hasInlineMachine && item.machineLabel !== null ? (
						<div className="flex min-w-0 items-center gap-2 border-t border-wb-border pt-2 text-xs">
							{props.machineOnline === undefined ? null : (
								<StatusDot online={props.machineOnline} />
							)}
							<span className="min-w-0 truncate text-foreground" title={item.machineLabel}>
								{displayMachine}
							</span>
							{props.machineOnline === undefined ? null : (
								<span className="ml-auto shrink-0 text-faint-foreground">
									{props.machineOnline ? 'online' : 'offline'}
								</span>
							)}
						</div>
					) : null}
				</div>
			</ContextSection>
			{item.workspaces.length > 0 ? (
				<ContextSection title="Workspace">
					<div className="flex flex-wrap items-center gap-2">
						<ApprovalWorkspaces item={item} onSelect={props.onSelectWorkspace} />
					</div>
				</ContextSection>
			) : null}
			{item.requester === null && item.machineLabel !== null ? (
				<ContextSection title="Machine">
					<div className="flex min-w-0 items-center gap-2">
						{props.machineOnline === undefined ? null : <StatusDot online={props.machineOnline} />}
						<span className="min-w-0 truncate" title={item.machineLabel}>
							{displayMachine}
						</span>
						{props.machineOnline === undefined ? null : (
							<span className="ml-auto text-faint-foreground">
								{props.machineOnline ? 'online' : 'offline'}
							</span>
						)}
					</div>
				</ContextSection>
			) : null}
			{related ? (
				<ContextSection title="Related thread">
					<button
						type="button"
						aria-label={`Related thread: ${related.title}`}
						onClick={related.onOpen}
						className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-wb-border bg-wb-raised px-3 py-2.5 text-left text-sm text-foreground outline-none hover:bg-wb-hover focus-visible:ring-2 focus-visible:ring-ring"
					>
						<span className="min-w-0 wrap-anywhere">{related.title}</span>
						<ArrowRightIcon className="size-4 shrink-0" aria-hidden="true" />
					</button>
				</ContextSection>
			) : null}
			<ContextSection title="Earlier decisions">
				{earlier.length === 0 ? (
					<p className="text-faint-foreground">
						{props.historyUnavailable === true
							? 'History unavailable. Refresh to try again.'
							: props.historyLoading === true
								? 'Loading earlier decisions…'
								: 'No related decisions found.'}
					</p>
				) : (
					<div
						data-earlier-decisions-card=""
						className="overflow-hidden rounded-lg border border-wb-border bg-wb-raised"
					>
						<ul className="flex min-w-0 flex-col divide-y divide-wb-border/60">
							{visibleEarlier.map((decision: ApprovalWorkbenchItem): ReactElement => {
								const decidedMs = earlierDecisionTimeMs(decision);
								const decisionRequester =
									decision.requester === null ? null : formatDisplayIdentifier(decision.requester);
								const metaText = [decisionRequester, decision.harness].filter(Boolean).join(' · ');
								const rowContent = (
									<>
										<span className="flex w-full min-w-0 items-center justify-between gap-2">
											<span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
												{decision.question}
											</span>
											<StatusBadge tone={earlierDecisionBadgeVariant(decision.outcomeLabel)}>
												{decision.outcomeLabel}
											</StatusBadge>
										</span>
										{metaText.length > 0 || decidedMs !== null ? (
											<span className="flex w-full min-w-0 items-center justify-between gap-2 text-xs text-faint-foreground">
												<span className="min-w-0 truncate">{metaText}</span>
												{decidedMs === null ? null : (
													<time
														dateTime={new Date(decidedMs).toISOString()}
														className="shrink-0 tabular-nums"
													>
														{formatDecisionTime(decidedMs, props.nowMs)}
													</time>
												)}
											</span>
										) : null}
									</>
								);
								return (
									<li
										key={decision.requestId}
										data-earlier-decision={decision.requestId}
										className="min-w-0"
									>
										{props.onSelectDecision === undefined ? (
											<div className="flex w-full min-w-0 flex-col gap-1 px-3 py-2.5 text-left">
												{rowContent}
											</div>
										) : (
											<button
												type="button"
												onClick={(): void => {
													props.onSelectDecision?.(decision.requestId);
												}}
												className="flex w-full min-w-0 cursor-pointer flex-col gap-1 px-3 py-2.5 text-left transition-colors outline-none hover:bg-wb-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
											>
												{rowContent}
											</button>
										)}
									</li>
								);
							})}
						</ul>
						{earlier.length > DEFAULT_EARLIER_DECISIONS_LIMIT ? (
							<button
								type="button"
								onClick={(): void => {
									setExpandedForRequestId(showAllEarlier ? null : item.requestId);
								}}
								className="w-full cursor-pointer border-t border-wb-border/60 px-3 py-2 text-center text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-wb-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
							>
								{showAllEarlier ? 'Show fewer' : `Show ${String(hiddenEarlierCount)} more`}
							</button>
						) : null}
					</div>
				)}
			</ContextSection>
		</div>
	);
}
