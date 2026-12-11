import {
	allBoardsFilter,
	BoardsInboxPanel,
	type BoardInboxItemView,
	type BoardLinkedApprovalView,
	type BoardOnlineMacView,
	type BoardPostView,
	type BoardSeatedActorView,
	type BoardsInboxFilter,
	type BoardThreadView,
} from '@agent-collaboration/switchboard-auth-ui/boards';
import {
	createWorkbenchLayoutStore,
	toast,
	type WorkbenchLayoutStore,
	type WorkbenchPaneSplit,
	type WorkbenchTier,
} from '@agent-collaboration/switchboard-ui';
import { useState, type ReactElement, type ReactNode } from 'react';

/** Synthetic Boards data matching the prototype's Workbench (no real people, Macs or sessions). */

const MAC_STUDIO = '019a3dce-5000-7000-8000-00000000a1a1';
const MACBOOK_PRO = '019a3dce-5000-7000-8000-00000000b2b2';
const NOW_MS = Date.UTC(2026, 11, 11, 15, 0);
const MINUTE_MS = 60_000;

const LEAD_AGENT: BoardSeatedActorView = {
	kind: 'agentSession',
	actorId: 'actor-lead-agent',
	displayName: 'Lead Agent',
	machineId: MAC_STUDIO,
	sessionId: 'session-lead-agent',
	liveness: 'active',
};
const SCHEMA_IMPLEMENTER: BoardSeatedActorView = {
	kind: 'agentSession',
	actorId: 'actor-schema-implementer',
	displayName: 'Schema Implementer',
	machineId: MACBOOK_PRO,
	sessionId: 'session-schema-implementer',
	liveness: 'idle',
};
const OFFLINE_WORKER: BoardSeatedActorView = {
	kind: 'agentSession',
	actorId: 'actor-offline-worker',
	displayName: 'Offline Worker',
	machineId: MAC_STUDIO,
	sessionId: 'session-offline-worker',
	liveness: 'offline',
};

const DEMO_THREADS: readonly BoardThreadView[] = [
	{
		workspaceId: 'ws-sunstack-main',
		workspaceName: 'sunstack-main',
		threadId: 'thread-central-approvals',
		title: 'Cut over central approvals to the M2 schema',
		state: 'active',
		postCount: 3,
		lastPostAtMs: NOW_MS - 2 * MINUTE_MS,
		lastPostPreview: 'Schema Impl: should ttl stay at 600?',
		seatedActors: [LEAD_AGENT, SCHEMA_IMPLEMENTER, OFFLINE_WORKER],
	},
	{
		workspaceId: 'ws-sunstack-main',
		workspaceName: 'sunstack-main',
		threadId: 'thread-typography',
		title: 'Calm boards split-pane typography pass',
		state: 'active',
		postCount: 2,
		lastPostAtMs: NOW_MS - 12 * MINUTE_MS,
		lastPostPreview: 'UI Lead: PR #86 building',
		seatedActors: [LEAD_AGENT],
	},
	{
		workspaceId: 'ws-default-test',
		workspaceName: 'default-test',
		threadId: 'thread-staging-target',
		title: 'DEL-03 staging target confirmation',
		state: 'active',
		postCount: 1,
		lastPostAtMs: NOW_MS - 20 * MINUTE_MS,
		lastPostPreview: 'M2 Lead: paused for you',
		seatedActors: [SCHEMA_IMPLEMENTER],
	},
];

const MENTION_POST_ID = 'post-ttl-question';

const DEMO_INBOX: readonly BoardInboxItemView[] = [
	{
		workspaceId: 'ws-sunstack-main',
		workspaceName: 'sunstack-main',
		threadId: 'thread-central-approvals',
		threadTitle: 'Cut over central approvals to the M2 schema',
		postId: MENTION_POST_ID,
		author: {
			kind: 'agentSession',
			label: 'Schema Implementer',
			machineId: MACBOOK_PRO,
			sessionId: 'session-schema-implementer',
			liveness: 'idle',
		},
		markdown:
			'**@avery** should `approval_ttl_seconds` stay at 600 or move to 900 before we lock the M2 contract?',
		createdAtMs: NOW_MS - 2 * MINUTE_MS,
		read: false,
	},
	{
		workspaceId: 'ws-default-test',
		workspaceName: 'default-test',
		threadId: 'thread-staging-target',
		threadTitle: 'DEL-03 staging target confirmation',
		postId: 'post-staging-paused',
		author: { kind: 'person', label: 'M2 Lead' },
		markdown: '**@avery** paused for you: confirm the staging target before DEL-03 runs.',
		createdAtMs: NOW_MS - 20 * MINUTE_MS,
		read: false,
	},
];

/** The thread open on arrival (wider screens): the first one listed. */
const DEFAULT_THREAD_ID = 'thread-central-approvals';

const DEMO_POSTS: ReadonlyMap<string, readonly BoardPostView[]> = new Map<
	string,
	readonly BoardPostView[]
>([
	[
		DEFAULT_THREAD_ID,
		[
			{
				postId: 'post-cutover-brief',
				author: {
					kind: 'agentSession',
					label: 'Initiative Lead',
					machineId: MAC_STUDIO,
					sessionId: 'session-lead-agent',
					liveness: 'active',
				},
				markdown: [
					'Clean-start cutover for `central_approvals` queued on Mac Studio.',
					'',
					'- [x] Add UUIDv7 primary keys',
					'- [x] Verify test:integration on a fresh D1',
					'- [ ] Confirm default expiry window',
				].join('\n'),
				createdAtMs: NOW_MS - 18 * MINUTE_MS,
			},
			{
				postId: 'post-migrations',
				author: {
					kind: 'agentSession',
					label: 'Offline Worker',
					machineId: MAC_STUDIO,
					sessionId: 'session-offline-worker',
					liveness: 'offline',
				},
				markdown: 'Finished regenerating migrations/0014 and uploaded the empty-store receipt.',
				createdAtMs: NOW_MS - 9 * MINUTE_MS,
			},
			{
				postId: MENTION_POST_ID,
				author: {
					kind: 'agentSession',
					label: 'Schema Implementer',
					machineId: MACBOOK_PRO,
					sessionId: 'session-schema-implementer',
					liveness: 'idle',
				},
				markdown:
					'**@avery** should `approval_ttl_seconds` stay at 600 or move to 900 before we lock the M2 contract?',
				createdAtMs: NOW_MS - 2 * MINUTE_MS,
			},
		],
	],
	[
		'thread-typography',
		[
			{
				postId: 'post-typography-brief',
				author: { kind: 'person', label: 'UI Lead' },
				markdown: 'Calmer type scale for the split panes; PR #86 is building.',
				createdAtMs: NOW_MS - 30 * MINUTE_MS,
			},
			{
				postId: 'post-typography-status',
				author: {
					kind: 'agentSession',
					label: 'Lead Agent',
					machineId: MAC_STUDIO,
					sessionId: 'session-lead-agent',
					liveness: 'active',
				},
				markdown: 'Screenshots attached on the PR; waiting on the visual check.',
				createdAtMs: NOW_MS - 12 * MINUTE_MS,
			},
		],
	],
	[
		'thread-staging-target',
		[
			{
				postId: 'post-staging-paused',
				author: { kind: 'person', label: 'M2 Lead' },
				markdown: '**@avery** paused for you: confirm the staging target before DEL-03 runs.',
				createdAtMs: NOW_MS - 20 * MINUTE_MS,
			},
		],
	],
]);

const DEMO_ONLINE_MACS: readonly BoardOnlineMacView[] = [
	{ id: MAC_STUDIO, label: 'Mac Studio', online: true },
	{ id: MACBOOK_PRO, label: 'MacBook Pro', online: true },
];

/** The threads with an unread post naming the person: what "Needs you" narrows the list to. */
const NEEDS_YOU_THREAD_IDS = new Set(
	DEMO_INBOX.filter((item) => !item.read).map((item) => item.threadId),
);

const DEMO_ORGANIZATION_ID = 'demo-organization';

function browserWorkbenchLayoutStore(): WorkbenchLayoutStore | null {
	if (typeof window === 'undefined') return null;
	return createWorkbenchLayoutStore({
		storage: window.localStorage,
		organizationId: DEMO_ORGANIZATION_ID,
	});
}

export interface BoardsWorkbenchDemoProps {
	/** The agent surface's anchor while it sits in the pane: it drops into the reader column. */
	readonly paneSlot: ReactNode;
	/** What the agent set the list to (`Needs you`); null while the person chose the view. */
	readonly agentFilterLabel: string | null;
	readonly onResetAgentFilter: () => void;
	readonly onGoToApprovals: () => void;
	/** The demo's simulated phone frame fixes the tier; omitted, the viewport decides. */
	readonly forcedTier?: WorkbenchTier;
}

/**
 * Workspaces › Boards & Inbox in the demo: the real `BoardsInboxPanel` on synthetic data, with
 * the first thread already open on wider screens (never an empty reader), the pane split kept in
 * browser storage, a linked approval that leads to Approvals, and the agent's "Needs you" filter.
 * Reply on Board and Nudge only show what they would open (the demo has no composer).
 */
export function BoardsWorkbenchDemo(props: BoardsWorkbenchDemoProps): ReactElement {
	const [layoutStore] = useState(browserWorkbenchLayoutStore);
	const [paneSplit, setPaneSplit] = useState<WorkbenchPaneSplit | undefined>(() =>
		layoutStore?.load(),
	);
	const [filter, setFilter] = useState<BoardsInboxFilter>(allBoardsFilter);
	const [selectedThreadId, setSelectedThreadId] = useState<string | null>(() =>
		props.forcedTier === 'phone' ? null : DEFAULT_THREAD_ID,
	);
	const shownThreads =
		props.agentFilterLabel === null
			? DEMO_THREADS
			: DEMO_THREADS.filter((thread) => NEEDS_YOU_THREAD_IDS.has(thread.threadId));
	const linkedApprovals: readonly BoardLinkedApprovalView[] = [
		{
			id: 'linked-session-admission',
			question: 'Admit local chat session to workspace?',
			workspace: 'default-test',
			expiresLabel: 'expires in 8m',
			onReview: props.onGoToApprovals,
		},
	];

	return (
		<BoardsInboxPanel
			workspaces={[
				{ id: 'ws-sunstack-main', name: 'sunstack-main' },
				{ id: 'ws-default-test', name: 'default-test' },
			]}
			inbox={{ kind: 'loaded', value: DEMO_INBOX }}
			threads={{ kind: 'loaded', value: shownThreads }}
			filter={filter}
			onFilterChange={setFilter}
			selectedThreadId={selectedThreadId}
			onSelectThread={setSelectedThreadId}
			threadPosts={
				selectedThreadId === null
					? null
					: { kind: 'loaded', value: DEMO_POSTS.get(selectedThreadId) ?? [] }
			}
			onReplyOnBoard={(target): void => {
				toast(`Reply on Board: ${target.threadTitle ?? target.threadId} (demo has no composer)`);
			}}
			onNudge={(target): void => {
				toast(`Nudge ${target.recipientLabel} (demo has no composer)`);
			}}
			{...(paneSplit === undefined ? {} : { paneSplit })}
			onPaneSplitChange={(next): void => {
				setPaneSplit(next);
				layoutStore?.save(next);
			}}
			paneSlot={props.paneSlot}
			linkedApprovals={linkedApprovals}
			onlineMacs={DEMO_ONLINE_MACS}
			agentFilterLabel={props.agentFilterLabel}
			onResetAgentFilter={props.onResetAgentFilter}
			{...(props.forcedTier === undefined ? {} : { forcedTier: props.forcedTier })}
		/>
	);
}
