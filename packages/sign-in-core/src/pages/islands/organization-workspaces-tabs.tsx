import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import { useWorkbenchTier } from '@agent-collaboration/switchboard-ui/shell';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from '@agent-collaboration/switchboard-ui/ui/tabs';
import { InboxIcon, SlidersHorizontalIcon } from 'lucide-react';
import {
	startTransition,
	useContext,
	useState,
	Suspense,
	type ReactNode,
	type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';

import { AgentBoardsActive } from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import type { BoardWorkspace } from '#sign-in-core/pages/islands/boards-inbox-calls';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/** The two built-in Workspaces views: the Boards and the person's inbox, or workspace management. */
export type WorkspacesSubTab = 'boards' | 'manage';

/** A view a host adds after the built-in two (for example an MCP portal's), keyed by its ID. */
export interface WorkspacesExtraTab<ExtraTabId extends string> {
	readonly id: ExtraTabId;
	readonly label: string;
	readonly icon?: ReactNode;
	readonly content: ReactNode;
}

const subTabQueryKey = 'tab';

/**
 * `?tab=manage` opens Manage and `?tab=<id>` opens a host-added tab named in `extraTabIds`;
 * anything else opens Boards & Inbox, the page's default view (D4).
 */
export function readWorkspacesSubTab<ExtraTabId extends string = never>(
	search: string,
	extraTabIds: readonly ExtraTabId[] = [],
): WorkspacesSubTab | ExtraTabId {
	const requested = new URLSearchParams(search).get(subTabQueryKey);
	if (requested === 'manage') return 'manage';
	const extraTab = extraTabIds.find((id) => id === requested);
	return extraTab ?? 'boards';
}

/**
 * The same URL naming `tab=<view>` for any view but the default Boards & Inbox, which has no
 * `tab`, so a reload or a shared link reopens the chosen view.
 */
export function urlWithWorkspacesSubTab(
	loc: { readonly pathname: string; readonly search: string; readonly hash: string },
	tab: string,
): string {
	const params = new URLSearchParams(loc.search);
	if (tab === 'boards') params.delete(subTabQueryKey);
	else params.set(subTabQueryKey, tab);
	const search = params.toString();
	return `${loc.pathname}${search.length > 0 ? `?${search}` : ''}${loc.hash}`;
}

type BoardsTab = typeof import('./workspace-boards-tab').WorkspaceBoardsTab;
let loadedBoards: BoardsTab | null = null;
async function loadBoards(): Promise<{ default: BoardsTab }> {
	const boards = await import('./workspace-boards-tab');
	loadedBoards = boards.WorkspaceBoardsTab;
	return { default: loadedBoards };
}
const LazyWorkspaceBoardsTab = lazyChunk(loadBoards);
export async function prefetchWorkspaceBoards(): Promise<void> {
	if (!loadedBoards) await loadBoards();
}

function BoardsContent(props: Parameters<BoardsTab>[0]): ReactElement {
	const [LoadedBoards] = useState(() => loadedBoards);
	if (LoadedBoards) return <LoadedBoards {...props} />;
	return (
		<ChunkErrorBoundary onRetry={LazyWorkspaceBoardsTab.retry}>
			<Suspense fallback={<BoardsLoading />}>
				<LazyWorkspaceBoardsTab {...props} />
			</Suspense>
		</ChunkErrorBoundary>
	);
}

function BoardsLoading(): ReactElement {
	return (
		<div aria-busy="true" aria-label="Loading Boards" className="flex flex-col gap-2">
			<Skeleton size="md" />
			<Skeleton size="sm" />
		</div>
	);
}

/**
 * Workspaces' page title with its segmented `Boards & Inbox | Manage` (and any host-added tabs)
 * beside it. The title is the page's only `<h1>`: Manage is rendered with `pageTitleFromHost` so
 * it adds none of its own. Manage (the existing panel) stays mounted under
 * either tab, so its listing (which supplies Boards its workspaces), sheets and `#status` keep their
 * state; Boards mounts the first time it is shown and then stays, so a filter or selection survives
 * switching back and forth.
 */
export function OrganizationWorkspacesTabs<ExtraTabId extends string = never>(props: {
	readonly activeTab?: WorkspacesSubTab | ExtraTabId;
	readonly initialTab: WorkspacesSubTab | ExtraTabId;
	readonly manage: ReactNode;
	readonly topbarSlot?: HTMLElement | null;
	/** The phone top bar's place for the same switch. */
	readonly phoneTopbarSlot?: HTMLElement | null;
	readonly organizationId: OrganizationId;
	/** The signed-in viewer's person ID, forwarded to Boards so own posts highlight as "You". */
	readonly viewerPersonId?: string;
	/** The workspaces Manage listed; null until its listing loaded. */
	readonly workspaces: readonly BoardWorkspace[] | null;
	/** Visible directory refusal or initial load failure to display in Boards. */
	readonly directoryFailure?: string | null;
	readonly ports: PersonLinkCallPorts;
	/** Views added after Boards & Inbox and Manage; absent, the page has exactly those two. */
	readonly extraTabs?: readonly WorkspacesExtraTab<ExtraTabId>[];
	readonly onTabChange?: (tab: WorkspacesSubTab | ExtraTabId) => void;
}): ReactElement {
	const extraTabs = props.extraTabs ?? [];
	const parentBoardsActive = useContext(AgentBoardsActive);
	const [localTab, setTab] = useState<WorkspacesSubTab | ExtraTabId>(props.initialTab);
	const tab = props.activeTab ?? localTab;
	const [boardsOpened, setBoardsOpened] = useState(props.initialTab === 'boards');

	function knownTab(value: unknown): WorkspacesSubTab | ExtraTabId | null {
		if (value === 'boards' || value === 'manage') return value;
		return extraTabs.find((extraTab) => extraTab.id === value)?.id ?? null;
	}

	const phone = useWorkbenchTier(undefined) === 'phone';
	const inShell = props.topbarSlot !== undefined;
	const phoneSwitcher = (
		<TabsList aria-label="Workspaces view" layout="inline">
			<TabsTrigger phoneHitbox size="sm" value="boards">
				<InboxIcon className="size-3.5" aria-hidden="true" />
				Boards
			</TabsTrigger>
			<TabsTrigger phoneHitbox size="sm" value="manage">
				<SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
				Manage
			</TabsTrigger>
			{extraTabs.map(({ id, label, icon }) => (
				<TabsTrigger phoneHitbox size="sm" key={id} value={id}>
					{icon}
					{label}
				</TabsTrigger>
			))}
		</TabsList>
	);
	const switcher = (
		<TabsList
			aria-label="Workspaces view"
			variant="segmented"
			layout={extraTabs.length > 0 ? 'inline' : 'fit'}
		>
			<TabsTrigger phoneHitbox size="sm" value="boards">
				<InboxIcon className="size-3.5" aria-hidden="true" />
				<span className="truncate">Boards & Inbox</span>
			</TabsTrigger>
			<TabsTrigger phoneHitbox size="sm" value="manage">
				<SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
				<span className="truncate">Manage</span>
			</TabsTrigger>
			{extraTabs.map(({ id, label, icon }) => (
				<TabsTrigger phoneHitbox size="sm" key={id} value={id}>
					{icon}
					<span className="truncate">{label}</span>
				</TabsTrigger>
			))}
		</TabsList>
	);
	return (
		<Tabs
			data-workspaces-tabs={tab}
			gap={phone && tab === 'boards' ? 'none' : 'default'}
			value={tab}
			onValueChange={(value): void => {
				const next = knownTab(value);
				if (next === null) return;
				const selectTab = (): void => {
					setTab(next);
					if (next === 'boards') setBoardsOpened(true);
					props.onTabChange?.(next);
				};
				if (next === 'boards' && loadedBoards === null) startTransition(selectTab);
				else selectTab();
			}}
		>
			{inShell ? (
				<>
					<h1 className="sr-only">Workspaces</h1>
					{phone
						? props.phoneTopbarSlot
							? createPortal(phoneSwitcher, props.phoneTopbarSlot)
							: null
						: props.topbarSlot
							? createPortal(switcher, props.topbarSlot)
							: null}
				</>
			) : (
				<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
					<h1 className="text-xl font-semibold tracking-tight text-foreground">Workspaces</h1>
					{switcher}
				</div>
			)}
			<TabsContent value="boards" keepMounted data-workspaces-boards="">
				{boardsOpened || tab === 'boards' ? (
					<AgentBoardsActive.Provider value={parentBoardsActive && tab === 'boards'}>
						<BoardsContent
							organizationId={props.organizationId}
							{...(props.viewerPersonId === undefined
								? {}
								: { viewerPersonId: props.viewerPersonId })}
							workspaces={props.workspaces}
							{...(props.directoryFailure === undefined
								? {}
								: { directoryFailure: props.directoryFailure })}
							ports={props.ports}
						/>
					</AgentBoardsActive.Provider>
				) : null}
			</TabsContent>
			<TabsContent value="manage" keepMounted>
				{props.manage}
			</TabsContent>
			{extraTabs.map((extraTab) => (
				<TabsContent key={extraTab.id} value={extraTab.id}>
					{extraTab.content}
				</TabsContent>
			))}
		</Tabs>
	);
}
