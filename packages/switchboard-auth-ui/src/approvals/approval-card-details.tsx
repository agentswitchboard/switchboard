import { Badge, type BadgeProps } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import {
	CheckCircle2Icon,
	ChevronDownIcon,
	ChevronUpIcon,
	ClockIcon,
	XCircleIcon,
} from 'lucide-react';
import {
	isValidElement,
	memo,
	useCallback,
	useId,
	useState,
	type ComponentProps,
	type ReactElement,
	type ReactNode,
} from 'react';

import type { ApprovalRequestRecord } from './approval-schema';
import {
	type StatusPresentation,
	requestPresentation,
	APPROVAL_REQUEST_STATUS_PRESENTATION,
	SESSION_ACTION_STATUS_PRESENTATION,
	SESSION_JOIN_STATUS_PRESENTATION,
} from './approval-status-presentation';
import type { SessionActionApprovalCardRecord } from './session-action-approval-schema';
import type { SessionJoinApprovalRecord } from './session-join-approval-schema';
import type { ApprovalCollapsePhase } from './use-approval-confirmation';
type ApprovalRecord =
	| ApprovalRequestRecord
	| SessionActionApprovalCardRecord
	| SessionJoinApprovalRecord
	| { readonly status: 'waiting' | 'approved' | 'denied' };
export type OutcomeLabel =
	| ReturnType<typeof requestPresentation>['label']
	| (typeof SESSION_ACTION_STATUS_PRESENTATION)[SessionActionApprovalCardRecord['status']]['label'];

export function approvalOutcomeLabel(request: ApprovalRecord): OutcomeLabel {
	if ('kind' in request && request.kind !== 'sessionAction')
		return requestPresentation(request).label;
	if (request.status === 'denied') return APPROVAL_REQUEST_STATUS_PRESENTATION.denied.label;
	if (request.status === 'cancelled' || request.status === 'decided')
		return SESSION_JOIN_STATUS_PRESENTATION[request.status].label;
	return SESSION_ACTION_STATUS_PRESENTATION[request.status].label;
}

export interface ApprovalDetailsInteraction {
	readonly surface?: 'card' | 'pane' | undefined;
	readonly keepDecidedExpanded?: boolean | undefined;
	readonly metaLine?: ReactNode | undefined;
	readonly outcomeDetail?: string | undefined;
	readonly detailsExpanded?: boolean | undefined;
	readonly onDetailsExpandedChange?: ((requestId: string, expanded: boolean) => void) | undefined;
	readonly collapseDelayMs?: number | undefined;
}

export function ApprovalCardSurface({
	surface = 'card',
	...attributes
}: ComponentProps<'div'> & Pick<ApprovalDetailsInteraction, 'surface'>): ReactElement {
	return surface === 'pane' ? (
		<div className="@container min-w-0" data-sb-approval-surface="pane" {...attributes} />
	) : (
		<Card emphasis="strong" padding="md" {...attributes} />
	);
}

export function decidedWorkspaceLabelClass(keepDecidedExpanded: boolean | undefined): string {
	return keepDecidedExpanded === true
		? 'max-w-48 truncate @sm:max-w-72'
		: 'max-w-28 truncate @sm:max-w-44';
}

export function ApprovalTechnicalDetails({
	children,
}: {
	readonly children: ReactNode;
}): ReactElement {
	return (
		<details
			data-sb-approval-technical-details=""
			className="group rounded-lg border border-border-subtle bg-input/40 text-xs"
		>
			<summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2 font-medium text-muted-foreground select-none hover:text-foreground">
				<span>Technical details</span>
				<ChevronDownIcon
					className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
					aria-hidden="true"
				/>
			</summary>
			<dl className="flex flex-col divide-y divide-border-subtle border-t border-border-subtle">
				{children}
			</dl>
		</details>
	);
}

function ApprovalOutcome({
	status,
	appearance,
	label,
	detail,
}: {
	readonly status: ReactNode;
	readonly appearance: StatusPresentation | undefined;
	readonly label: OutcomeLabel;
	readonly detail: string | undefined;
}): ReactElement {
	const tone =
		appearance?.outcomeTone ??
		(isValidElement<BadgeProps>(status) && status.type === Badge
			? status.props.variant
			: undefined);
	const declined = tone === 'destructive';
	const positive = tone === 'positive';
	const OutcomeIcon = declined ? XCircleIcon : positive ? CheckCircle2Icon : ClockIcon;
	return (
		<div
			role="status"
			className="flex items-center gap-2 border-t border-border-subtle pt-3 text-xs font-medium text-muted-foreground"
		>
			<OutcomeIcon
				className={
					declined ? 'size-4 text-destructive' : positive ? 'size-4 text-positive' : 'size-4'
				}
				aria-hidden="true"
			/>
			{detail ?? (appearance?.expired ? 'Expired · no decision' : label)}
		</div>
	);
}

interface ApprovalCardDetailsProps extends ApprovalDetailsInteraction {
	readonly requestId: string;
	readonly waitingHeader: ReactNode;
	readonly collapsePhase: ApprovalCollapsePhase;
	readonly decided?:
		| {
				readonly status: ReactNode;
				readonly outcomeLabel?: OutcomeLabel;
				readonly appearance?: StatusPresentation;
				readonly workspace?: ReactNode;
				readonly summary: string;
				readonly decidedAt?: string | undefined;
		  }
		| undefined;
	readonly children: ReactNode;
}

const WaitingApprovalHeader = memo(
	function WaitingApprovalHeader({
		children,
	}: {
		readonly children: ReactNode;
		readonly frozen: boolean;
	}): ReactNode {
		return children;
	},
	// Settlement can change the waiting badge and expiry text before the header switches.
	(_previous, next): boolean => next.frozen,
);

export function ApprovalCardDetails(props: ApprovalCardDetailsProps): ReactElement {
	const detailsId = useId();
	const [detailsExpanded, setDetailsExpanded] = useState(false);
	const { requestId, onDetailsExpandedChange, collapsePhase, outcomeDetail } = props;
	const detailsCleanupRef = useCallback(
		(node: HTMLDivElement | null): (() => void) | undefined => {
			if (node === null) return undefined;
			return (): void => {
				onDetailsExpandedChange?.(requestId, false);
			};
		},
		[onDetailsExpandedChange, requestId],
	);
	const confirming = collapsePhase === 'confirming';
	const decided = confirming ? undefined : props.decided;
	const outcomeLabel = decided?.outcomeLabel;
	const pane = props.surface === 'pane';
	const alwaysExpanded = pane || props.keepDecidedExpanded === true;
	const expanded =
		alwaysExpanded || decided === undefined || (props.detailsExpanded ?? detailsExpanded);
	const decidedAt = decided?.decidedAt;
	const decidedTime = pane || decidedAt === undefined ? undefined : new Date(decidedAt);
	const timeLabel = decidedTime?.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	const ChevronIcon = expanded ? ChevronUpIcon : ChevronDownIcon;

	return (
		<>
			{pane ? null : decided === undefined ? (
				<WaitingApprovalHeader frozen={confirming}>{props.waitingHeader}</WaitingApprovalHeader>
			) : alwaysExpanded ? (
				<div className="@container flex flex-wrap items-center justify-between gap-2">
					<div className="flex min-w-0 flex-wrap items-center gap-1.5">
						{decided.status}
						{decided.workspace}
					</div>
					{decidedTime !== undefined ? (
						<span className="font-mono text-xs text-faint-foreground">
							<time dateTime={decidedAt}>{timeLabel}</time>
						</span>
					) : null}
				</div>
			) : (
				<div className="@container">
					<Button
						type="button"
						variant="ghost"
						size="2xs"
						align="start"
						className="w-full min-w-0"
						aria-expanded={expanded}
						aria-controls={detailsId}
						disabled={collapsePhase !== 'steady'}
						onClick={(): void => {
							setDetailsExpanded(!expanded);
							onDetailsExpandedChange?.(requestId, !expanded);
						}}
					>
						{decided.status}
						{decided.workspace}
						<span className="min-w-0 flex-1 truncate text-left" title={decided.summary}>
							{decided.summary}
						</span>
						{decidedTime !== undefined ? (
							<time
								className="shrink-0 text-faint-foreground"
								dateTime={decidedAt}
								title={decidedTime.toLocaleString()}
							>
								{timeLabel}
							</time>
						) : null}
						<span className="inline-flex shrink-0 items-center gap-1">
							{expanded ? 'Hide' : 'Details'}
							<ChevronIcon aria-hidden="true" />
						</span>
					</Button>
				</div>
			)}
			<div
				id={detailsId}
				ref={detailsCleanupRef}
				aria-hidden={!expanded}
				inert={!expanded}
				className="approval-details-grid duration-300 ease-out motion-reduce:transition-none"
			>
				<div className="min-h-0 overflow-hidden">
					{props.children}
					{alwaysExpanded &&
					outcomeLabel !== undefined &&
					collapsePhase === 'steady' &&
					(pane || outcomeDetail !== undefined || decided?.appearance?.expired) ? (
						<div className="pt-4">
							<ApprovalOutcome
								status={decided?.status}
								appearance={decided?.appearance}
								label={outcomeLabel}
								detail={outcomeDetail}
							/>
						</div>
					) : null}
				</div>
			</div>
		</>
	);
}
