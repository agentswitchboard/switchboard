import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from '@agent-collaboration/switchboard-ui/ui/tabs';
import * as React from 'react';

import type { BoardWorkspace } from '#sign-in-core/pages/islands/boards-inbox-calls';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/** The two Workspaces views: the Boards and the person's inbox, or workspace management. */
export type WorkspacesSubTab = 'boards' | 'manage';

const subTabQueryKey = 'tab';

/** `?tab=manage` opens Manage; anything else opens Boards & Inbox, the page's default view (D4). */
export function readWorkspacesSubTab(search: string): WorkspacesSubTab {
	return new URLSearchParams(search).get(subTabQueryKey) === 'manage' ? 'manage' : 'boards';
}

/**
 * The same URL naming `tab=manage` for Manage and no `tab` for the default Boards & Inbox, so a
 * reload or a shared link reopens the chosen view.
 */
export function urlWithWorkspacesSubTab(
	loc: { readonly pathname: string; readonly search: string; readonly hash: string },
	tab: WorkspacesSubTab,
): string {
	const params = new URLSearchParams(loc.search);
	if (tab === 'manage') params.set(subTabQueryKey, 'manage');
	else params.delete(subTabQueryKey);
	const search = params.toString();
	return `${loc.pathname}${search.length > 0 ? `?${search}` : ''}${loc.hash}`;
}

function isWorkspacesSubTab(value: unknown): value is WorkspacesSubTab {
	return value === 'boards' || value === 'manage';
}

/** The Boards view (and the Markdown it renders) loads the first time it is shown. */
const LazyWorkspaceBoardsTab = React.lazy(async () => {
	const boards = await import('#sign-in-core/pages/islands/workspace-boards-tab');
	return { default: boards.WorkspaceBoardsTab };
});

function BoardsLoading(): React.ReactElement {
	return (
		<div aria-busy="true" aria-label="Loading Boards" className="flex flex-col gap-2">
			<Skeleton size="md" />
			<Skeleton size="sm" />
		</div>
	);
}

/**
 * Workspaces' page title with its segmented `Boards & Inbox | Manage` beside it. The title is the
 * page's only `<h1>`: Manage is rendered with `pageTitleFromHost` so it adds none of its own.
 * Manage (the existing panel) stays mounted under
 * either tab, so its listing (which supplies Boards its workspaces), sheets and `#status` keep their
 * state; Boards mounts the first time it is shown and then stays, so a filter or selection survives
 * switching back and forth.
 */
export function OrganizationWorkspacesTabs(props: {
	readonly initialTab: WorkspacesSubTab;
	readonly manage: React.ReactNode;
	readonly organizationId: OrganizationId;
	/** The workspaces Manage listed; null until its listing loaded. */
	readonly workspaces: readonly BoardWorkspace[] | null;
	readonly ports: PersonLinkCallPorts;
	readonly onTabChange?: (tab: WorkspacesSubTab) => void;
}): React.ReactElement {
	const [tab, setTab] = React.useState<WorkspacesSubTab>(props.initialTab);
	const [boardsOpened, setBoardsOpened] = React.useState(props.initialTab === 'boards');
	return (
		<Tabs
			value={tab}
			onValueChange={(value): void => {
				if (!isWorkspacesSubTab(value)) return;
				setTab(value);
				if (value === 'boards') setBoardsOpened(true);
				props.onTabChange?.(value);
			}}
		>
			{/* The page's one title; the sub-tabs sit right-aligned beside it (owner-approved mock). */}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="text-xl font-semibold tracking-tight text-foreground">Workspaces</h1>
				<div className="shrink-0">
					<TabsList aria-label="Workspaces view" layout="inline">
						<TabsTrigger value="boards">Boards & Inbox</TabsTrigger>
						<TabsTrigger value="manage">Manage</TabsTrigger>
					</TabsList>
				</div>
			</div>
			<TabsContent value="boards" keepMounted>
				{boardsOpened ? (
					<React.Suspense fallback={<BoardsLoading />}>
						<LazyWorkspaceBoardsTab
							organizationId={props.organizationId}
							workspaces={props.workspaces}
							ports={props.ports}
						/>
					</React.Suspense>
				) : null}
			</TabsContent>
			<TabsContent value="manage" keepMounted>
				{props.manage}
			</TabsContent>
		</Tabs>
	);
}
