import { CopyableId } from '@agent-collaboration/switchboard-ui';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { MessageSquareIcon, ArrowRightIcon } from 'lucide-react';
import { useId, type ReactElement, type ReactNode } from 'react';

import {
	LIVENESS_BADGES,
	formatMacPresenceLabel,
	LivenessDot,
	machineLabel,
	nudgeTargetOfSeatedAgent,
} from './boards-inbox-parts';
import {
	distinctNudgeButtonLabel,
	effectiveSeatedAgentLiveness,
	isBoardMacConnected,
	nudgeButtonAccessibleName,
	seatedAgentsOf,
	type BoardLinkedApprovalView,
	type BoardNudgeTarget,
	type BoardOnlineMacView,
	type BoardSeatedAgentView,
	type BoardThreadView,
} from './boards-inbox-view-model';

function InspectorSection(props: {
	readonly title: string;
	readonly children: ReactNode;
}): ReactElement {
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2.5">
			<h3 id={headingId} className="text-xs font-bold text-foreground">
				{props.title}
			</h3>
			{props.children}
		</section>
	);
}

/** One seated agent on one line: its liveness dot, name over `<Mac> · <liveness>`, and Nudge. */
function SeatedAgentRow(props: {
	readonly agent: BoardSeatedAgentView;
	readonly agents: readonly BoardSeatedAgentView[];
	readonly thread: BoardThreadView;
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	readonly machineLabels: ReadonlyMap<string, string> | undefined;
	readonly onPrefetchComposer?: (() => void) | undefined;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { agent, agents, thread, onNudge } = props;
	const liveness = effectiveSeatedAgentLiveness(agent, props.connectedMachineIds);
	// The row already shows the name, so the button says just `Nudge`, unless agents' names share
	// a long prefix or are identical; then it shows the part that tells them apart.
	const disambiguatedLabel = distinctNudgeButtonLabel(agent, agents);
	const visibleLabel = disambiguatedLabel.startsWith('Nudge …') ? disambiguatedLabel : 'Nudge';
	return (
		<li
			data-seated-agent={agent.actorId}
			className="flex min-w-0 flex-col gap-1 rounded-lg border border-wb-border bg-wb-raised px-2.5 py-2"
		>
			<div className="flex min-w-0 items-center gap-2">
				<LivenessDot liveness={liveness} />
				<span className="min-w-0 flex-1 truncate text-xs font-bold text-foreground">
					{agent.displayName}
				</span>
				{onNudge === undefined ? null : (
					<div className="ml-auto shrink-0">
						<Button
							type="button"
							variant="outline"
							size="xs"
							aria-label={nudgeButtonAccessibleName(agent, agents)}
							onPointerEnter={props.onPrefetchComposer}
							onFocus={props.onPrefetchComposer}
							onTouchStart={props.onPrefetchComposer}
							onClick={(): void => {
								onNudge(nudgeTargetOfSeatedAgent({ ...agent, liveness }, thread));
							}}
						>
							<MessageSquareIcon className="size-3.5" aria-hidden="true" />
							{visibleLabel}
						</Button>
					</div>
				)}
			</div>
			<div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-faint-foreground">
				<span className="min-w-0 truncate">
					{`${machineLabel(agent.machineId, props.machineLabels)} · ${LIVENESS_BADGES[liveness].label}`}
				</span>
				{agent.sessionId.length > 0 ? (
					<span className="shrink-0">
						<CopyableId id={agent.sessionId} label="session ID" />
					</span>
				) : null}
			</div>
		</li>
	);
}

function SeatedOnThread(props: {
	readonly thread: BoardThreadView | undefined;
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	readonly machineLabels: ReadonlyMap<string, string> | undefined;
	readonly onPrefetchComposer?: (() => void) | undefined;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { thread, onNudge } = props;
	if (thread === undefined) {
		return <p className="text-xs text-faint-foreground">Select a thread to see who is seated.</p>;
	}
	if (thread.seatedActors.length === 0) {
		return <p className="text-xs text-faint-foreground">No agents on this thread.</p>;
	}
	const agents = seatedAgentsOf(thread);
	const displayOnlyActors = thread.seatedActors.filter((actor) => actor.kind !== 'agentSession');
	return (
		<ul aria-label={`Seated on ${thread.title}`} className="flex min-w-0 flex-col gap-2">
			{agents.map((agent) => (
				<SeatedAgentRow
					onPrefetchComposer={props.onPrefetchComposer}
					key={agent.actorId}
					agent={agent}
					agents={agents}
					thread={thread}
					connectedMachineIds={props.connectedMachineIds}
					machineLabels={props.machineLabels}
					{...(onNudge === undefined ? {} : { onNudge })}
				/>
			))}
			{displayOnlyActors.map((actor) => (
				<li
					key={actor.actorId}
					data-seated-person={actor.kind === 'person' ? actor.actorId : undefined}
					data-seated-unknown={actor.kind === 'unknown' ? actor.actorId : undefined}
					className="flex min-w-0 items-center gap-2.5 rounded-lg border border-wb-border bg-wb-raised px-2.5 py-2"
				>
					<span className="min-w-0 truncate text-xs font-bold text-foreground">
						{actor.displayName}
					</span>
					<span className="ml-auto shrink-0 text-xs text-faint-foreground">
						{actor.kind === 'person' ? 'Person' : 'Unknown'}
					</span>
				</li>
			))}
		</ul>
	);
}

function LinkedApprovalCard(props: { readonly approval: BoardLinkedApprovalView }): ReactElement {
	const { approval } = props;
	return (
		<li
			data-linked-approval={approval.id}
			className="flex min-w-0 flex-col gap-2 rounded-lg border border-wb-border-attention bg-wb-raised p-2.5"
		>
			<span className="min-w-0 text-xs font-bold wrap-anywhere text-foreground">
				{approval.question}
			</span>
			<span className="min-w-0 truncate text-xs text-faint-foreground">
				{`${approval.workspace} · ${approval.expiresLabel}`}
			</span>
			<div className="flex items-center justify-between gap-2">
				<Badge variant="warning">Waiting</Badge>
				{approval.onReview === undefined ? null : (
					<Button type="button" variant="secondary" size="xs" onClick={approval.onReview}>
						<ArrowRightIcon className="size-3.5" aria-hidden="true" />
						Review
					</Button>
				)}
			</div>
		</li>
	);
}

function MacRow(props: {
	readonly nowMs: number | undefined;
	readonly mac: BoardOnlineMacView;
}): ReactElement {
	const { mac } = props;
	const status = isBoardMacConnected(mac)
		? 'online'
		: mac.presence === 'unknown'
			? 'unknown'
			: 'offline';
	return (
		<li
			data-board-mac-status={status}
			data-board-mac={mac.id}
			className="flex min-w-0 items-center gap-2 text-xs"
		>
			<LivenessDot
				liveness={status === 'online' ? 'active' : status === 'unknown' ? null : 'offline'}
			/>
			<span className="min-w-0 truncate text-muted-foreground">{mac.label}</span>
			<span className="ml-auto shrink-0 text-faint-foreground">
				{formatMacPresenceLabel(mac, props.nowMs)}
			</span>
		</li>
	);
}

/**
 * The Workbench inspector pane: who is seated on the selected thread (one line each, with Nudge),
 * the approvals linked to the Boards, and the Macs the threads run on.
 */
export function BoardsInboxInspectorPane(props: {
	readonly thread: BoardThreadView | undefined;
	readonly linkedApprovals: readonly BoardLinkedApprovalView[];
	readonly nowMs?: number | undefined;
	readonly macs: readonly BoardOnlineMacView[];
	readonly connectedMachineIds?: ReadonlySet<string> | undefined;
	/**
	 * Mac names by machine ID, so a seated agent's line names its Mac (`Mac Studio · Active`); a Mac
	 * missing from it shows its short ID.
	 */
	readonly machineLabels?: ReadonlyMap<string, string>;
	readonly onPrefetchComposer?: (() => void) | undefined;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { onNudge } = props;
	return (
		<div className="flex min-w-0 flex-col gap-4 p-3.5">
			<InspectorSection title="Seated agents">
				<SeatedOnThread
					onPrefetchComposer={props.onPrefetchComposer}
					thread={props.thread}
					connectedMachineIds={props.connectedMachineIds}
					machineLabels={props.machineLabels}
					{...(onNudge === undefined ? {} : { onNudge })}
				/>
			</InspectorSection>
			<InspectorSection title="Linked approvals">
				{props.linkedApprovals.length === 0 ? (
					<p className="text-xs text-faint-foreground">No pending approvals</p>
				) : (
					<ul aria-label="Linked approvals" className="flex min-w-0 flex-col gap-2">
						{props.linkedApprovals.map((approval) => (
							<LinkedApprovalCard key={approval.id} approval={approval} />
						))}
					</ul>
				)}
			</InspectorSection>
			<InspectorSection title="Macs">
				{props.macs.length === 0 ? (
					<p className="text-xs text-faint-foreground">No Macs on this thread.</p>
				) : (
					<ul aria-label="Macs" className="flex min-w-0 flex-col gap-1.5">
						{props.macs.map((mac) => (
							<MacRow nowMs={props.nowMs} key={mac.id} mac={mac} />
						))}
					</ul>
				)}
			</InspectorSection>
		</div>
	);
}
