import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { ExternalLinkIcon, ReplyIcon, MessageSquareIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { LivenessDot, LIVENESS_BADGES, ThreadStatusBadge } from '../admin/boards-inbox-parts';
import {
	boardMachineLabel,
	boardThreadStatus,
	type BoardNudgeTarget,
} from '../admin/boards-inbox-view-model';
import { formatShortId } from '../admin/format-short-id';
import type {
	BoardInboxListSection,
	LiveAgentsListSection,
	KnownWorkspaceSummary,
} from '../catalog/switchboard-catalog';
import type { ComposerLiveAgentItem, SwitchboardComposerCallbacks } from './switchboard-registry';

const inboxLabels = { all: 'All threads', 'needs-you': 'Needs you', active: 'Active threads' };
const agentLabels = {
	all: 'All agents',
	active: 'Active agents',
	idle: 'Idle agents',
	offline: 'Offline agents',
};

function BoardResults(props: {
	readonly label: string;
	readonly workspaceId: string | null;
	readonly machineId: string | null;
	readonly callbacks: SwitchboardComposerCallbacks;
	readonly noun: 'agent' | 'thread';
	readonly children: readonly ReactElement[];
}): ReactElement {
	const { workspaceId, machineId, noun, children } = props;
	const machine =
		machineId === null
			? null
			: (props.callbacks.knownMachineLabels?.get(machineId) ??
				props.callbacks.liveAgents?.find((agent) => agent.machineId === machineId)?.machineLabel ??
				boardMachineLabel(machineId));
	const workspace =
		workspaceId === null
			? null
			: (props.callbacks.knownWorkspaces?.find((ws) => ws.id === workspaceId)?.name ??
				formatShortId(workspaceId));
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
				<span className="min-w-0 truncate">
					<strong className="text-foreground">{props.label}</strong>
					{workspace === null ? null : ` · ${workspace}`}
					{machine === null ? null : ` · ${machine}`}
				</span>
				<Badge variant="neutral">
					{children.length} {noun}
					{children.length === 1 ? '' : 's'}
				</Badge>
			</div>
			{children.length === 0 ? (
				<p className="rounded-lg border border-border-subtle bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
					No matching {noun}s.
				</p>
			) : (
				<ul className="flex min-w-0 flex-col gap-2">{children}</ul>
			)}
		</div>
	);
}

export function BoardInboxList({
	section,
	callbacks,
}: {
	readonly section: BoardInboxListSection;
	readonly callbacks: SwitchboardComposerCallbacks;
}): ReactElement {
	const { onSelectBoardThread, onReplyOnBoard, unreadThreadIds } = callbacks;
	const workspaceShownInHeader =
		section.workspaceId !== null &&
		callbacks.knownWorkspaces?.some(
			(ws: KnownWorkspaceSummary): boolean => ws.id === section.workspaceId,
		) === true;
	const threads = (callbacks.boardThreads ?? []).filter((thread) => {
		if (section.workspaceId !== null && thread.workspaceId !== section.workspaceId) return false;
		return (
			section.filter === 'all' ||
			(thread.state === 'active' &&
				(section.filter === 'active' || unreadThreadIds?.has(thread.threadId) === true))
		);
	});
	return (
		<BoardResults
			noun="thread"
			label={inboxLabels[section.filter]}
			workspaceId={section.workspaceId}
			machineId={null}
			callbacks={callbacks}
		>
			{threads.map((thread) => (
				<li
					key={thread.threadId}
					data-sb-board-thread-row={thread.threadId}
					className="flex min-w-0 items-center gap-2 rounded-lg border border-border-subtle bg-card/50 px-3.5 py-2.5"
				>
					<div className="flex min-w-0 flex-1 flex-col gap-1">
						<span className="truncate text-sm font-semibold text-foreground">{thread.title}</span>
						<div className="flex flex-wrap items-center gap-1.5">
							{workspaceShownInHeader ? null : (
								<span className="truncate text-xs text-faint-foreground">
									{thread.workspaceName}
								</span>
							)}
							<ThreadStatusBadge
								status={boardThreadStatus(
									thread,
									unreadThreadIds?.has(thread.threadId) === true,
									callbacks.connectedMachineIds,
								)}
							/>
						</div>
					</div>
					{onSelectBoardThread === undefined ? null : (
						<Button
							type="button"
							variant="outline"
							size="xs"
							onClick={(): void => onSelectBoardThread(thread.threadId)}
						>
							<ExternalLinkIcon className="size-3.5" aria-hidden="true" />
							Open
						</Button>
					)}
					{onReplyOnBoard === undefined || thread.state !== 'active' ? null : (
						<Button
							type="button"
							variant="outline"
							size="xs"
							onClick={(): void =>
								onReplyOnBoard({
									workspaceId: thread.workspaceId,
									workspaceName: thread.workspaceName,
									threadId: thread.threadId,
									threadTitle: thread.title,
								})
							}
						>
							<ReplyIcon className="size-3.5" aria-hidden="true" />
							Reply
						</Button>
					)}
				</li>
			))}
		</BoardResults>
	);
}

export function composerNudgeTarget(agent: ComposerLiveAgentItem): BoardNudgeTarget {
	const {
		workspaceId,
		workspaceName,
		machineId,
		sessionId,
		displayName,
		liveness,
		sourceThreadId,
		sourceThreadTitle,
	} = agent;
	return {
		workspaceId,
		workspaceName,
		machineId,
		sessionId,
		recipientLabel: displayName,
		liveness,
		sourceThreadId,
		sourceThreadTitle,
	};
}

export function LiveAgentsList({
	section,
	callbacks,
}: {
	readonly section: LiveAgentsListSection;
	readonly callbacks: SwitchboardComposerCallbacks;
}): ReactElement {
	const { onNudgeAgent } = callbacks;
	const workspaceShownInHeader =
		section.workspaceId !== null &&
		callbacks.knownWorkspaces?.some(
			(ws: KnownWorkspaceSummary): boolean => ws.id === section.workspaceId,
		) === true;
	const agents = (callbacks.liveAgents ?? []).filter(
		(agent) =>
			(section.workspaceId === null || agent.workspaceId === section.workspaceId) &&
			(section.machineId === null || agent.machineId === section.machineId) &&
			(section.liveness === 'all' || agent.liveness === section.liveness),
	);
	return (
		<BoardResults
			noun="agent"
			label={agentLabels[section.liveness]}
			workspaceId={section.workspaceId}
			machineId={section.machineId}
			callbacks={callbacks}
		>
			{agents.map((agent) => (
				<li
					key={agent.actorId}
					data-sb-live-agent-row={agent.actorId}
					className="flex min-w-0 items-center gap-2 rounded-lg border border-border-subtle bg-card/50 px-3.5 py-2.5"
				>
					<LivenessDot liveness={agent.liveness} />
					<div className="flex min-w-0 flex-1 flex-col">
						<span className="truncate text-sm font-semibold text-foreground">
							{agent.displayName}
						</span>
						<span className="truncate text-xs text-faint-foreground">
							{workspaceShownInHeader
								? `${agent.machineLabel} · ${LIVENESS_BADGES[agent.liveness].label}`
								: `${agent.machineLabel} · ${agent.workspaceName} · ${LIVENESS_BADGES[agent.liveness].label}`}
						</span>
					</div>
					{onNudgeAgent === undefined ? null : (
						<Button
							type="button"
							variant="outline"
							size="xs"
							aria-label={`Nudge ${agent.displayName}`}
							onClick={(): void => onNudgeAgent(composerNudgeTarget(agent))}
						>
							<MessageSquareIcon className="size-3.5" aria-hidden="true" />
							Nudge
						</Button>
					)}
				</li>
			))}
		</BoardResults>
	);
}
