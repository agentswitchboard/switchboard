// Disable Zod's JIT before constructing any browser schema.
import '#sign-in-core/pages/islands/zod-without-jit';
import type {
	KnownWorkspaceSummary,
	WorkspaceMemberCandidateLookup,
} from '@agent-collaboration/switchboard-auth-ui';
import { CeremonyFrame } from '@agent-collaboration/switchboard-ui';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import * as React from 'react';
import type { ReactElement } from 'react';
import { z } from 'zod';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import {
	AgentPageLocation,
	AgentBoardsActive,
} from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import type { BoardWorkspace } from '#sign-in-core/pages/islands/boards-inbox-calls';
import {
	signedInPersonLink,
	LiveSwitchboardShell,
} from '#sign-in-core/pages/islands/live-switchboard-shell';
import {
	createOrganizationAdminLink,
	maxWorkspaceListingPages,
	type OrganizationAdminLink,
	type OrganizationAdminCallOutcome,
	type OrganizationAdminPorts,
	type PersonLinkCallPorts,
	type PersonLinkConnection,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { canJoinWorkspacesAsOwnerForState } from '#sign-in-core/pages/islands/organization-admin-shell-capabilities';
import {
	OrganizationWorkspacesTabs,
	readWorkspacesSubTab,
	urlWithWorkspacesSubTab,
	type WorkspacesSubTab,
} from '#sign-in-core/pages/islands/organization-workspaces-tabs';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';
import { lookupWorkspaceMemberCandidate } from '#sign-in-core/pages/islands/workspace-member-candidate-lookup';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';

import {
	buildCleanedCreateWorkspaceUrl,
	readCreateWorkspaceDraftFromSearch,
	type CreateWorkspaceDraftInput,
} from './create-workspace-draft-url';

const viewerSessionSchema = z.object({
	user: z.object({ id: z.string().min(1) }).optional(),
});

export async function loadViewerPersonId(
	fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
	try {
		const response = await fetchImpl('/api/auth/get-session', {
			method: 'GET',
			credentials: 'same-origin',
		});
		if (!response.ok) return undefined;
		const parsed = viewerSessionSchema.safeParse(await response.json().catch((): null => null));
		return parsed.success ? parsed.data.user?.id : undefined;
	} catch {
		return undefined;
	}
}

const LazyOrganizationAdmin = React.lazy(async () => {
	const [{ OrganizationAdmin }, { verifySecondFactor }, { confirmBrowserPasskey }] =
		await Promise.all([
			import('#sign-in-core/pages/islands/organization-admin'),
			import('#sign-in-core/pages/islands/browser-second-factor'),
			import('#sign-in-core/pages/islands/passkey-step-up'),
		]);
	const organizationAdminPorts: OrganizationAdminPorts = {
		...signedInPersonLink,
		verifySecondFactor,
		confirmPasskey: confirmBrowserPasskey,
		loadViewerPersonId: () => loadViewerPersonId(),
		reload: (): void => location.reload(),
	};

	return {
		default: (
			props: Omit<React.ComponentProps<typeof OrganizationAdmin>, 'ports'>,
		): ReactElement => <OrganizationAdmin {...props} ports={organizationAdminPorts} />,
	};
});

function ManageLoading(): ReactElement {
	return (
		<div id="status" role="status" aria-busy="true" aria-label="Loading Manage">
			<Skeleton size="md" />
		</div>
	);
}

type BoardsDirectory =
	| { readonly kind: 'listed'; readonly workspaces: readonly OrganizationWorkspace[] }
	| { readonly kind: 'refused'; readonly reason: string }
	| { readonly kind: 'unavailable' };

/** Boards needs the caller's workspace directory without the Manage audit read. */
async function listBoardsDirectory(
	link: OrganizationAdminLink,
	owner: boolean,
): Promise<BoardsDirectory> {
	const workspaces: OrganizationWorkspace[] = [];
	let after: string | null = null;
	for (let count = 0; count < maxWorkspaceListingPages; count += 1) {
		const page: OrganizationAdminCallOutcome<'listOrganizationWorkspaces'> = await link.sendOnce({
			call: 'listOrganizationWorkspaces',
			body: { operationId: signedInPersonLink.nextId(), after, limit: 100 },
		});
		if (page.kind === 'link-refused') return { kind: 'refused', reason: page.reason.kind };
		if (page.kind !== 'answered') return { kind: 'unavailable' };
		let last: string | null = after;
		for (const { workspace, callerMembership } of page.answer.workspaces) {
			if (last !== null && workspace.workspaceId <= last) return { kind: 'unavailable' };
			last = workspace.workspaceId;
			// Match the Manage directory's visibility rule, including pending memberships.
			if (owner || callerMembership !== 'notMember') workspaces.push(workspace);
		}
		const next: string | null = page.answer.next;
		if (next === null) return { kind: 'listed', workspaces };
		if (next !== last || next === after) return { kind: 'unavailable' };
		after = next;
	}
	return { kind: 'unavailable' };
}

function OrganizationAdminShellRoute(props: {
	readonly state: Extract<SignInIslandState, { readonly kind: 'organization-admin' }> & {
		readonly navigation?: SignedInNavigationState;
	};
}): ReactElement {
	const { state } = props;
	const [initialDraft] = React.useState<CreateWorkspaceDraftInput | null>(() =>
		typeof window === 'undefined'
			? null
			: readCreateWorkspaceDraftFromSearch(window.location.search),
	);
	const [createSheetOpen, setCreateSheetOpen] = React.useState(() => initialDraft !== null);
	const [workspaceName, setWorkspaceName] = React.useState(() => initialDraft?.name ?? '');
	const [workspaceDescription, setWorkspaceDescription] = React.useState(
		() => initialDraft?.description ?? '',
	);
	const [knownWorkspaces, setKnownWorkspaces] = React.useState<readonly KnownWorkspaceSummary[]>(
		[],
	);

	React.useEffect(() => {
		if (
			typeof window === 'undefined' ||
			readCreateWorkspaceDraftFromSearch(window.location.search) === null
		) {
			return;
		}
		window.history.replaceState(
			window.history.state,
			'',
			buildCleanedCreateWorkspaceUrl(window.location),
		);
	}, []);

	const [boardWorkspaces, setBoardWorkspaces] = React.useState<readonly BoardWorkspace[] | null>(
		null,
	);
	const [tabSlot, setTabSlot] = React.useState<HTMLDivElement | null>(null);
	const [initialSubTab] = React.useState<WorkspacesSubTab>(() =>
		readWorkspacesSubTab(typeof window === 'undefined' ? '' : window.location.search),
	);
	// Boards & Inbox is a multi-pane Workbench that uses the full width; Manage keeps the column.
	const [activeSubTab, setActiveSubTab] = React.useState<WorkspacesSubTab>(initialSubTab);

	const handleWorkspacesChanged = React.useCallback(
		(items: readonly OrganizationWorkspace[]): void => {
			setKnownWorkspaces(
				items.map((item) => ({
					id: item.workspaceId,
					name: item.name,
				})),
			);
			setBoardWorkspaces(
				items
					.filter((item) => item.state === 'active')
					.map((item) => ({ workspaceId: item.workspaceId, name: item.name })),
			);
		},
		[],
	);

	const [manageOpened, setManageOpened] = React.useState(
		state.navigation === undefined || initialSubTab === 'manage' || createSheetOpen,
	);
	const [directoryStatus, setDirectoryStatus] = React.useState('');
	const owner = canJoinWorkspacesAsOwnerForState(state);
	const { organizationId } = state;
	// Boards owns its own ordered client. Hand it the idle connection only after the
	// directory has consumed its final reply, so there is never a second reader.
	const takeListedConnection = React.useRef<(() => PersonLinkConnection | undefined) | null>(null);
	const [boardPorts] = React.useState<PersonLinkCallPorts>(() => ({
		nextId: signedInPersonLink.nextId,
		openPersonLink: async (id) => {
			const listed = takeListedConnection.current?.();
			if (listed?.kind === 'open' && listed.isOpen()) return listed;
			return signedInPersonLink.openPersonLink(id);
		},
	}));
	React.useEffect(() => {
		if (manageOpened) return undefined;
		let active = true;
		let handedOff = false;
		let connection: PersonLinkConnection | undefined;
		const link = createOrganizationAdminLink({
			organizationId,
			ports: {
				nextId: signedInPersonLink.nextId,
				openPersonLink: async (id) => {
					connection = await signedInPersonLink.openPersonLink(id);
					return connection;
				},
			},
		});
		void listBoardsDirectory(link, owner)
			.catch((): BoardsDirectory => ({ kind: 'unavailable' }))
			.then((result): void => {
				if (!active) return;
				switch (result.kind) {
					case 'listed':
						takeListedConnection.current = () => {
							takeListedConnection.current = null;
							handedOff = true;
							return connection;
						};
						handleWorkspacesChanged(result.workspaces);
						return;
					case 'refused':
						setDirectoryStatus(`Central refused: ${result.reason}`);
						break;
					case 'unavailable':
						setDirectoryStatus('Workspaces are unavailable.');
						break;
					default:
						result satisfies never;
				}
				link.close();
			});
		return (): void => {
			active = false;
			takeListedConnection.current = null;
			if (!handedOff) link.close();
		};
	}, [manageOpened, organizationId, owner, handleWorkspacesChanged]);
	const handleSubTabChange = React.useCallback((tab: WorkspacesSubTab): void => {
		setActiveSubTab(tab);
		if (tab === 'manage') setManageOpened(true);
		window.history.replaceState(
			window.history.state,
			'',
			urlWithWorkspacesSubTab(window.location, tab),
		);
	}, []);

	const lookupAddMemberCandidate = React.useCallback(
		(email: string): Promise<WorkspaceMemberCandidateLookup> =>
			lookupWorkspaceMemberCandidate({ organizationId: state.organizationId, email }),
		[state.organizationId],
	);

	const admin = manageOpened ? (
		<React.Suspense fallback={<ManageLoading />}>
			<LazyOrganizationAdmin
				organizationId={state.organizationId}
				organizationName={state.organizationName}
				{...(state.viewerPersonId === undefined ? {} : { viewerPersonId: state.viewerPersonId })}
				operationId={state.operationId}
				showPeopleLink={state.showPeopleLink && state.navigation === undefined}
				// The shell supplies the visible page title and the tabs supply its accessible heading.
				pageTitleFromHost={state.navigation !== undefined}
				createDraft={{
					open: createSheetOpen,
					name: workspaceName,
					description: workspaceDescription,
					onOpenChange: setCreateSheetOpen,
					onNameChange: setWorkspaceName,
					onDescriptionChange: setWorkspaceDescription,
				}}
				onWorkspacesChanged={handleWorkspacesChanged}
				canJoinWorkspacesAsOwner={owner}
				lookupAddMemberCandidate={lookupAddMemberCandidate}
			/>
		</React.Suspense>
	) : (
		<div id="status" role="status" className="sr-only">
			{directoryStatus}
		</div>
	);
	return state.navigation === undefined ? (
		<CeremonyFrame wide>{admin}</CeremonyFrame>
	) : (
		<LiveSwitchboardShell
			navigation={state.navigation}
			knownWorkspaces={knownWorkspaces}
			topbarRightSlot={<div ref={setTabSlot} data-workspaces-switch="" />}
			personLink={signedInPersonLink}
			// WorkspacesPanel owns this page's `#status`; the shell banner takes another ID.
			statusElementId="shell-status"
			fullBleed={activeSubTab === 'boards'}
		>
			{activeSubTab === 'manage' ? (
				<AgentPageLocation
					page="workspaces"
					selection={null}
					listFilter={null}
					visibleItems={knownWorkspaces.map(({ id, name }) => ({
						itemKind: 'workspace',
						itemId: id,
						title: name,
					}))}
					availableCardKinds={['createWorkspace']}
				/>
			) : null}
			<AgentBoardsActive.Provider value={activeSubTab === 'boards'}>
				<OrganizationWorkspacesTabs
					initialTab={initialSubTab}
					topbarSlot={tabSlot}
					manage={admin}
					organizationId={state.organizationId}
					workspaces={boardWorkspaces}
					ports={boardPorts}
					onTabChange={handleSubTabChange}
				/>
			</AgentBoardsActive.Provider>
		</LiveSwitchboardShell>
	);
}

export function renderOrganizationAdminIsland(state: SignInIslandState): ReactElement | null {
	if (state.kind === 'signed-in-app' && state.initialRouteContext?.kind === 'organization-admin') {
		const { navigation } = state;
		const { organizationId, organizationName } = navigation.activeOrganization;
		return (
			<OrganizationAdminShellRoute
				state={{
					...state.initialRouteContext,
					organizationId,
					organizationName,
					showPeopleLink: navigation.destinations.includes('/people'),
					navigation,
				}}
			/>
		);
	}
	return state.kind === 'organization-admin' ? <OrganizationAdminShellRoute state={state} /> : null;
}
