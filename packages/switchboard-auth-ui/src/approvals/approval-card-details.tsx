import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { useEffect, useId, useState, type ReactElement, type ReactNode } from 'react';

import type { ApprovalCollapsePhase } from './use-approval-confirmation';

export interface ApprovalDetailsInteraction {
	readonly detailsExpanded?: boolean | undefined;
	readonly onDetailsExpandedChange?: ((requestId: string, expanded: boolean) => void) | undefined;
	readonly collapseDelayMs?: number | undefined;
}

interface ApprovalCardDetailsProps extends ApprovalDetailsInteraction {
	readonly requestId: string;
	readonly waitingHeader: ReactNode;
	readonly collapsePhase: ApprovalCollapsePhase;
	readonly decided?:
		| {
				readonly status: ReactNode;
				readonly workspace?: ReactNode;
				readonly summary: string;
				readonly decidedAt?: string | undefined;
		  }
		| undefined;
	readonly children: ReactNode;
}

export function ApprovalCardDetails(props: ApprovalCardDetailsProps): ReactElement {
	const detailsId = useId();
	const [detailsExpanded, setDetailsExpanded] = useState(false);
	const [lastWaitingHeader, setLastWaitingHeader] = useState(props.waitingHeader);
	const { requestId, onDetailsExpandedChange } = props;
	// Settlement can change the waiting badge and expiry text before the header switches.
	if (props.decided === undefined && lastWaitingHeader !== props.waitingHeader) {
		setLastWaitingHeader(props.waitingHeader);
	}
	useEffect(
		() => () => {
			onDetailsExpandedChange?.(requestId, false);
		},
		[onDetailsExpandedChange, requestId],
	);
	const decided = props.collapsePhase === 'confirming' ? undefined : props.decided;
	const expanded = decided === undefined || (props.detailsExpanded ?? detailsExpanded);
	const decidedTime = decided?.decidedAt === undefined ? undefined : new Date(decided.decidedAt);
	const ChevronIcon = expanded ? ChevronUpIcon : ChevronDownIcon;

	return (
		<>
			{decided === undefined ? (
				lastWaitingHeader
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
				aria-hidden={!expanded}
				inert={!expanded}
				className="approval-details-grid duration-300 ease-out motion-reduce:transition-none"
			>
				<div className="min-h-0 overflow-hidden">{props.children}</div>
			</div>
		</>
	);
}
