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
	memo,
	useCallback,
	useId,
	useState,
	type ComponentProps,
	type ReactElement,
	type ReactNode,
} from 'react';

import type { ApprovalRequestRecord, OptionEffect } from './approval-schema';
import type { SessionActionApprovalCardRecord } from './session-action-approval-schema';
import type { SessionJoinApprovalRecord } from './session-join-approval-schema';
import type { ApprovalCollapsePhase } from './use-approval-confirmation';

type ApprovalRecord =
	| ApprovalRequestRecord
	| SessionActionApprovalCardRecord
	| SessionJoinApprovalRecord;

const statusLabels = {
	waiting: 'Waiting',
	approved: 'Approved',
	declined: 'Declined',
	denied: 'Denied',
	aborted: 'Aborted',
	expired: 'Expired',
	timedOut: 'Timed out',
	cancelled: 'Cancelled',
	withdrawn: 'Withdrawn',
	superseded: 'Superseded',
	decided: 'Decided',
} as const satisfies Record<ApprovalRecord['status'], string>;

const optionLabels = {
	allow: 'Allowed',
	decline: 'Declined',
	abort: 'Aborted',
} as const satisfies Record<OptionEffect, string>;

type OutcomeLabel =
	| (typeof statusLabels)[keyof typeof statusLabels]
	| (typeof optionLabels)[OptionEffect]
	| 'Answered';

/** A decision made elsewhere may omit the option or withhold the answer. */
export function approvalOutcomeLabel(
	request: ApprovalRecord | { readonly status: 'waiting' | 'approved' | 'denied' },
): OutcomeLabel {
	if (request.status !== 'decided' || !('kind' in request)) return statusLabels[request.status];
	if (request.kind === 'providerQuestion') return request.answerWithheld ? 'Decided' : 'Answered';
	const option = request.offer.options.find(({ id }) => id === request.chosenOptionId);
	return option === undefined ? 'Decided' : optionLabels[option.effect];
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
	label,
	detail,
}: {
	readonly label: OutcomeLabel;
	readonly detail: string | undefined;
}): ReactElement {
	const declined = label === 'Declined' || label === 'Denied' || label === 'Aborted';
	const positive =
		label === 'Approved' || label === 'Allowed' || label === 'Answered' || label === 'Decided';
	return (
		<div
			role="status"
			className="flex items-center gap-2 border-t border-border-subtle pt-3 text-xs font-medium text-muted-foreground"
		>
			{declined ? (
				<XCircleIcon className="size-4 text-destructive" aria-hidden="true" />
			) : positive ? (
				<CheckCircle2Icon className="size-4 text-positive" aria-hidden="true" />
			) : (
				<ClockIcon className="size-4" aria-hidden="true" />
			)}
			{detail ?? (label === 'Expired' ? 'Expired · no decision' : label)}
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
	const { requestId, onDetailsExpandedChange } = props;
	const detailsCleanupRef = useCallback(
		(node: HTMLDivElement | null): (() => void) | undefined => {
			if (node === null) return undefined;
			return (): void => {
				onDetailsExpandedChange?.(requestId, false);
			};
		},
		[onDetailsExpandedChange, requestId],
	);
	const confirming = props.collapsePhase === 'confirming';
	const decided = confirming ? undefined : props.decided;
	const pane = props.surface === 'pane';
	const alwaysExpanded = pane || props.keepDecidedExpanded === true;
	const expanded =
		alwaysExpanded || decided === undefined || (props.detailsExpanded ?? detailsExpanded);
	const decidedTime = decided?.decidedAt === undefined ? undefined : new Date(decided.decidedAt);
	const ChevronIcon = expanded ? ChevronUpIcon : ChevronDownIcon;

	return (
		<>
			{pane ? null : decided === undefined ? (
				<WaitingApprovalHeader frozen={confirming}>{props.waitingHeader}</WaitingApprovalHeader>
			) : props.keepDecidedExpanded === true ? (
				<div className="@container flex flex-wrap items-center justify-between gap-2">
					<div className="flex min-w-0 flex-wrap items-center gap-1.5">
						{decided.status}
						{decided.workspace}
					</div>
					{decidedTime !== undefined ? (
						<span className="font-mono text-xs text-faint-foreground">
							<time dateTime={decided.decidedAt}>
								{decidedTime.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
							</time>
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
						disabled={props.collapsePhase !== 'steady'}
						onClick={(): void => {
							setDetailsExpanded(!expanded);
							props.onDetailsExpandedChange?.(props.requestId, !expanded);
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
								dateTime={decided.decidedAt}
								title={decidedTime.toLocaleString()}
							>
								{decidedTime.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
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
					decided?.outcomeLabel !== undefined &&
					props.collapsePhase === 'steady' ? (
						<div className="pt-4">
							<ApprovalOutcome label={decided.outcomeLabel} detail={props.outcomeDetail} />
						</div>
					) : null}
				</div>
			</div>
		</>
	);
}
