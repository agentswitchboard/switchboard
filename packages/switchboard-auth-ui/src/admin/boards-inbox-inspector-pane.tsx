import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { MessageSquareIcon } from 'lucide-react';
import { useId, type ReactElement, type ReactNode } from 'react';

import {
	LIVENESS_BADGES,
	machineLabel,
	nudgeTargetOfSeatedAgent,
	ThreadStateBadge,
} from './boards-inbox-parts';
import {
	distinctNudgeButtonLabel,
	nudgeButtonAccessibleName,
	seatedAgentsOf,
	type BoardNudgeTarget,
	type BoardSeatedAgentView,
	type BoardThreadView,
} from './boards-inbox-view-model';

function InspectorSection(props: {
	readonly title: string;
	readonly children: ReactNode;
}): ReactElement {
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2">
			<h3
				id={headingId}
				className="text-xs font-semibold tracking-wider text-faint-foreground uppercase"
			>
				{props.title}
			</h3>
			{props.children}
		</section>
	);
}

function InspectorFact(props: {
	readonly term: string;
	readonly children: ReactNode;
}): ReactElement {
	return (
		<div className="flex min-w-0 flex-col gap-0.5 rounded-md border border-wb-border bg-wb-input px-3 py-2">
			<dt className="text-xs text-faint-foreground">{props.term}</dt>
			<dd className="min-w-0 truncate text-sm font-medium text-foreground tabular-nums">
				{props.children}
			</dd>
		</div>
	);
}

function SeatedAgentRow(props: {
	readonly agent: BoardSeatedAgentView;
	readonly agents: readonly BoardSeatedAgentView[];
	readonly thread: BoardThreadView;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { agent, agents, thread, onNudge } = props;
	const liveness = LIVENESS_BADGES[agent.liveness];
	return (
		<li className="flex min-w-0 flex-col gap-2 rounded-md border border-wb-border bg-wb-raised/60 px-3 py-2.5">
			<div className="flex min-w-0 items-center gap-2">
				<span className="min-w-0 truncate text-sm font-semibold text-foreground">
					{agent.displayName}
				</span>
				<Badge variant={liveness.variant} dot>
					{liveness.label}
				</Badge>
			</div>
			<span className="font-mono text-xs text-faint-foreground">
				{machineLabel(agent.machineId)}
			</span>
			{onNudge === undefined ? null : (
				<Button
					type="button"
					variant="outline"
					size="xs"
					aria-label={nudgeButtonAccessibleName(agent, agents)}
					title={`Nudge ${agent.displayName}`}
					onClick={(): void => {
						onNudge(nudgeTargetOfSeatedAgent(agent, thread));
					}}
				>
					<MessageSquareIcon aria-hidden="true" />
					<span className="max-w-40 truncate">{distinctNudgeButtonLabel(agent, agents)}</span>
				</Button>
			)}
		</li>
	);
}

function SelectedThreadInspector(props: {
	readonly thread: BoardThreadView;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { thread, onNudge } = props;
	const agents = seatedAgentsOf(thread);
	const people = thread.seatedActors.filter((actor) => actor.kind === 'person');
	return (
		<div className="flex min-w-0 flex-col gap-5 p-4">
			<InspectorSection title="Seated agents & people">
				{thread.seatedActors.length === 0 ? (
					<p className="text-sm text-muted-foreground">Nobody is seated on this thread.</p>
				) : (
					<ul aria-label={`Seated on ${thread.title}`} className="flex min-w-0 flex-col gap-1.5">
						{agents.map((agent) => (
							<SeatedAgentRow
								key={agent.actorId}
								agent={agent}
								agents={agents}
								thread={thread}
								{...(onNudge === undefined ? {} : { onNudge })}
							/>
						))}
						{people.map((person) => (
							<li
								key={person.actorId}
								className="flex min-w-0 items-center gap-2 rounded-md border border-wb-border bg-wb-raised/60 px-3 py-2.5"
							>
								<span className="min-w-0 truncate text-sm font-semibold text-foreground">
									{person.displayName}
								</span>
								<Badge variant="neutral">Person</Badge>
							</li>
						))}
					</ul>
				)}
			</InspectorSection>
			<InspectorSection title="Thread">
				<dl className="grid min-w-0 grid-cols-2 gap-1.5">
					<InspectorFact term="Workspace">{thread.workspaceName}</InspectorFact>
					<InspectorFact term="State">
						<ThreadStateBadge state={thread.state} />
					</InspectorFact>
					<InspectorFact term="Posts">{thread.postCount}</InspectorFact>
				</dl>
			</InspectorSection>
		</div>
	);
}

/** Counts across what the list shows: the inspector's summary while no thread is selected. */
export interface BoardsOverviewCounts {
	readonly workspaceCount: number;
	readonly activeThreadCount: number;
	readonly unreadInboxCount: number;
	readonly liveAgentCount: number;
}

function BoardsOverview(props: { readonly counts: BoardsOverviewCounts }): ReactElement {
	const { counts } = props;
	return (
		<div className="flex min-w-0 flex-col gap-5 p-4">
			<InspectorSection title="Overview">
				<dl className="grid min-w-0 grid-cols-2 gap-1.5">
					<InspectorFact term="Workspaces">{counts.workspaceCount}</InspectorFact>
					<InspectorFact term="Active threads">{counts.activeThreadCount}</InspectorFact>
					<InspectorFact term="Unread for you">{counts.unreadInboxCount}</InspectorFact>
					<InspectorFact term="Live agents">{counts.liveAgentCount}</InspectorFact>
				</dl>
			</InspectorSection>
		</div>
	);
}

/**
 * The Workbench inspector pane: the selected thread's seated agents (each with its own Nudge) and
 * people with the thread's facts, or an overview of the visible Boards when none is selected.
 */
export function BoardsInboxInspectorPane(props: {
	readonly thread: BoardThreadView | undefined;
	readonly overview: BoardsOverviewCounts;
	readonly onNudge?: (target: BoardNudgeTarget) => void;
}): ReactElement {
	const { thread, onNudge } = props;
	return thread === undefined ? (
		<BoardsOverview counts={props.overview} />
	) : (
		<SelectedThreadInspector thread={thread} {...(onNudge === undefined ? {} : { onNudge })} />
	);
}
