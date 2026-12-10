import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { AlertCircleIcon } from 'lucide-react';
import { lazy, Suspense, type ReactElement } from 'react';

import type {
	BoardAuthorView,
	BoardNudgeTarget,
	BoardSeatedActorView,
	BoardSeatedAgentView,
	BoardSessionLiveness,
	BoardThreadView,
} from './boards-inbox-view-model';
import { formatShortId } from './format-short-id';

/** Shared pieces of the Boards & Inbox Workbench panes. */

const LazyMarkdownView = lazy(async () => {
	const markdown = await import('@agent-collaboration/switchboard-ui/markdown');
	return { default: markdown.MarkdownView };
});

export const LIVENESS_BADGES: Readonly<
	Record<
		BoardSessionLiveness,
		{ readonly label: string; readonly variant: 'positive' | 'neutral' | 'destructive' }
	>
> = {
	active: { label: 'Active', variant: 'positive' },
	idle: { label: 'Idle', variant: 'neutral' },
	offline: { label: 'Offline', variant: 'destructive' },
};

const postTimeFormat = new Intl.DateTimeFormat(undefined, {
	dateStyle: 'medium',
	timeStyle: 'short',
});

export function formatPostTime(ms: number): string {
	return postTimeFormat.format(new Date(ms));
}

/** The DOM ID of the reader pane's detail for one thread (its thread row controls it). */
export function boardThreadDetailId(threadId: string): string {
	return `board-thread-detail-${threadId}`;
}

export function machineLabel(machineId: string): string {
	return `Mac ${formatShortId(machineId)}`;
}

export function PostTime(props: { readonly ms: number }): ReactElement {
	return (
		<time
			className="ml-auto shrink-0 text-faint-foreground"
			dateTime={new Date(props.ms).toISOString()}
		>
			{formatPostTime(props.ms)}
		</time>
	);
}

/** A post's Markdown, rendered safely; its raw text shows while the renderer loads. */
export function PostMarkdown(props: { readonly markdown: string }): ReactElement {
	return (
		<Suspense
			fallback={
				<p className="min-w-0 whitespace-pre-wrap text-sm text-foreground">{props.markdown}</p>
			}
		>
			<LazyMarkdownView markdown={props.markdown} className="min-w-0 text-sm" />
		</Suspense>
	);
}

export function LoadingRows(props: { readonly label: string }): ReactElement {
	return (
		<div aria-busy="true" aria-label={props.label} className="flex flex-col gap-2 p-4">
			<Skeleton size="md" />
			<Skeleton size="sm" />
		</div>
	);
}

export function FailedRead(props: { readonly message: string }): ReactElement {
	return (
		<div className="p-3">
			<Alert variant="destructive">
				<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
				<AlertDescription>{props.message}</AlertDescription>
			</Alert>
		</div>
	);
}

export function ThreadStateBadge(props: {
	readonly state: BoardThreadView['state'];
}): ReactElement {
	return props.state === 'active' ? (
		<Badge variant="positive" dot>
			Active
		</Badge>
	) : (
		<Badge variant="neutral">Archived</Badge>
	);
}

/** A seated actor's pill on a thread row: agents carry their liveness and Mac in the title. */
export function SeatedActorChip(props: { readonly actor: BoardSeatedActorView }): ReactElement {
	const { actor } = props;
	if (actor.kind === 'person') {
		return <Badge variant="neutral">{actor.displayName}</Badge>;
	}
	const liveness = LIVENESS_BADGES[actor.liveness];
	return (
		<Badge
			variant={liveness.variant}
			dot
			data-seated-agent={actor.actorId}
			title={`${actor.displayName} on ${machineLabel(actor.machineId)}: ${liveness.label}`}
		>
			<span className="max-w-40 truncate">{actor.displayName}</span>
			<span className="sr-only">{liveness.label}</span>
		</Badge>
	);
}

/** Where a Nudge from a thread goes: one seated agent session, remembering the thread. */
export function nudgeTargetOfSeatedAgent(
	agent: BoardSeatedAgentView,
	thread: BoardThreadView,
): BoardNudgeTarget {
	return {
		workspaceId: thread.workspaceId,
		workspaceName: thread.workspaceName,
		machineId: agent.machineId,
		sessionId: agent.sessionId,
		recipientLabel: agent.displayName,
		liveness: agent.liveness,
		sourceThreadId: thread.threadId,
		sourceThreadTitle: thread.title,
	};
}

/** Where a Nudge from an inbox post goes: the agent session that wrote it. */
export function nudgeTargetOfAuthor(
	author: Extract<BoardAuthorView, { readonly kind: 'agentSession' }>,
	context: {
		readonly workspaceId: string;
		readonly workspaceName: string;
		readonly threadId: string;
		readonly threadTitle: string | null;
	},
): BoardNudgeTarget {
	return {
		workspaceId: context.workspaceId,
		workspaceName: context.workspaceName,
		machineId: author.machineId,
		sessionId: author.sessionId,
		recipientLabel: author.label,
		liveness: author.liveness,
		sourceThreadId: context.threadId,
		sourceThreadTitle: context.threadTitle,
	};
}
