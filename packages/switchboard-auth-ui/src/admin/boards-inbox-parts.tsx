import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { IconTooltip } from '@agent-collaboration/switchboard-ui/ui/tooltip';
import { cn } from 'cn';
import { AlertCircleIcon } from 'lucide-react';
import { lazy, Suspense, type ReactElement } from 'react';

import {
	boardMachineLabel,
	type BoardAuthorView,
	type BoardNudgeTarget,
	type BoardSeatedActorView,
	type BoardSeatedAgentView,
	type BoardSessionLiveness,
	type BoardThreadView,
	type BoardThreadStatus,
} from './boards-inbox-view-model';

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

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const RELATIVE_POST_TIME_WINDOW_MS = 7 * DAY_MS;

/**
 * A post's time. Given the current time, a post from the last week reads relative to it (`just
 * now`, `18m ago`, `3h ago`, `2d ago`); otherwise, or without the current time, it is the date and
 * time.
 */
export function formatPostTime(ms: number, nowMs?: number): string {
	if (nowMs !== undefined) {
		const ageMs = nowMs - ms;
		if (ageMs >= 0 && ageMs < RELATIVE_POST_TIME_WINDOW_MS) {
			if (ageMs < MINUTE_MS) return 'just now';
			if (ageMs < HOUR_MS) return `${String(Math.floor(ageMs / MINUTE_MS))}m ago`;
			if (ageMs < DAY_MS) return `${String(Math.floor(ageMs / HOUR_MS))}h ago`;
			return `${String(Math.floor(ageMs / DAY_MS))}d ago`;
		}
	}
	return postTimeFormat.format(new Date(ms));
}

/** The DOM ID of the reader pane's detail for one thread (its thread row controls it). */
export function boardThreadDetailId(threadId: string): string {
	return `board-thread-detail-${threadId}`;
}

/** A Mac's name when the page knows it (`Mac Studio`), else its short ID (`Mac …0000a1a1`). */
export function machineLabel(
	machineId: string,
	machineLabels?: ReadonlyMap<string, string>,
): string {
	return machineLabels?.get(machineId) ?? boardMachineLabel(machineId);
}

/**
 * One 7px liveness dot: green with a glow for an active session, amber for idle, muted for
 * offline or unknown. It stands alone (no second badge saying the same thing).
 */
export function LivenessDot(props: {
	readonly liveness: BoardSessionLiveness | null;
}): ReactElement {
	return (
		<span
			aria-hidden="true"
			data-liveness-dot={props.liveness ?? 'unknown'}
			className={cn(
				'inline-block size-2 shrink-0 rounded-full',
				props.liveness === 'active'
					? 'bg-positive shadow-sm shadow-positive'
					: props.liveness === 'idle'
						? 'bg-warning'
						: 'bg-muted-foreground/50',
			)}
		/>
	);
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

const STATUS_PILLS: Readonly<
	Record<
		BoardThreadStatus,
		{
			readonly label: string;
			readonly variant: 'warning' | 'positive' | 'neutral';
			readonly dot: boolean;
		}
	>
> = {
	'for-you': { label: 'For you', variant: 'warning', dot: false },
	working: { label: 'Working', variant: 'positive', dot: true },
	waiting: { label: 'Waiting', variant: 'warning', dot: false },
	archived: { label: 'Archived', variant: 'neutral', dot: false },
};

export function ThreadStatusBadge({
	status,
}: {
	readonly status: BoardThreadStatus;
}): ReactElement {
	const pill = STATUS_PILLS[status];
	return (
		<Badge variant={pill.variant} dot={pill.dot}>
			{pill.label}
		</Badge>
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

/**
 * A seated actor's pill: agents carry their liveness, and their Mac in a designed tooltip (Rule 4,
 * never a native `title`).
 */
export function SeatedActorChip(props: { readonly actor: BoardSeatedActorView }): ReactElement {
	const { actor } = props;
	switch (actor.kind) {
		case 'person':
		case 'unknown':
			return <Badge variant="neutral">{actor.displayName}</Badge>;
		case 'agentSession': {
			const liveness = LIVENESS_BADGES[actor.liveness];
			return (
				<IconTooltip
					label={`${actor.displayName} on ${machineLabel(actor.machineId)}: ${liveness.label}`}
					side="top"
				>
					<Badge variant={liveness.variant} dot data-seated-agent-chip={actor.actorId}>
						<span className="max-w-40 truncate">{actor.displayName}</span>
						<span className="sr-only">{liveness.label}</span>
					</Badge>
				</IconTooltip>
			);
		}
		default:
			return actor satisfies never;
	}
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
