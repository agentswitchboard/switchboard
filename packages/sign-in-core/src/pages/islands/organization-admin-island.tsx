// Disable Zod's JIT before constructing any browser schema.
import '#sign-in-core/pages/islands/zod-without-jit';
import type {
	KnownWorkspaceSummary,
	WorkspaceMemberCandidateLookup,
} from '@agent-collaboration/switchboard-auth-ui';
import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import { CeremonyFrame } from '@agent-collaboration/switchboard-ui';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { useRouter } from '@tanstack/react-router';
import {
	useMemo,
	useContext,
	useState,
	useRef,
	useSyncExternalStore,
	useCallback,
	Suspense,
	type ComponentProps,
} from 'react';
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
	listWorkspacesDirectory,
	type OrganizationAdminLink,
	type OrganizationAdminPorts,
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
import { createIslandStore, noSnapshot } from './island-subscriptions';
import type { OrganizationAdminProps } from './organization-admin';
import {
	createPersonLinkStore,
	PersonLinkStoreProvider,
	usePersonLinkStore,
} from './person-link-store';
import { RouteSearch } from './signed-in-route-search';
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

const LazyOrganizationAdmin = lazyChunk(async () => {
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
		default: (props: Omit<ComponentProps<typeof OrganizationAdmin>, 'ports'>): ReactElement => (
			<OrganizationAdmin {...props} ports={organizationAdminPorts} />
		),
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
	| Exclude<Awaited<ReturnType<typeof listWorkspacesDirectory>>, { kind: 'listed' }>;

/** Apply the same visibility rule as Manage, without requesting the audit log. */
async function listBoardsDirectory(
	link: OrganizationAdminLink,
	owner: boolean,
): Promise<BoardsDirectory> {
	const directory = await listWorkspacesDirectory({
		link,
		confirmSecondFactor: async () => false,
		nextId: signedInPersonLink.nextId,
	});
	if (directory.kind !== 'listed') return directory;
	return {
		kind: 'listed',
		workspaces: directory.entries
			.filter((entry) => owner || entry.callerMembership !== 'notMember')
			.map((entry) => entry.workspace),
	};
}

function OrganizationAdminShellRoute(props: ComponentProps<typeof WorkspaceRoute>): ReactElement {
	const shared = usePersonLinkStore();
	const [store] = useState(
		() =>
			shared ??
			createPersonLinkStore({
				organizationId: props.state.organizationId,
				ports: signedInPersonLink,
			}),
	);
	// This provider owns only the lifetime of a standalone store. Transport status
	// transitions must not rerender the route that initiated the directory read.
	const subscribeLifetime = useCallback(
		() => () => {
			if (!shared) store.close();
		},
		[shared, store],
	);
	useSyncExternalStore(subscribeLifetime, noSnapshot, noSnapshot);
	return (
		<PersonLinkStoreProvider value={store}>
			<WorkspaceRoute
				{...props}
				machines={
					props.machines ??
					(props.state.navigation?.destinations.includes('/machines') === true
						? machinesDocumentLink
						: undefined)
				}
			/>
		</PersonLinkStoreProvider>
	);
}

export function mergeKnownWorkspaces(
	previous: readonly KnownWorkspaceSummary[],
	items: readonly OrganizationWorkspace[],
): readonly KnownWorkspaceSummary[] {
	if (
		previous.length === items.length &&
		previous.every(
			({ id, name }, index) => id === items[index]?.workspaceId && name === items[index]?.name,
		)
	)
		return previous;
	return items.map(({ workspaceId, name }) => ({ id: workspaceId, name }));
}

export function mergeBoardWorkspaces(
	previous: readonly BoardWorkspace[] | null,
	items: readonly OrganizationWorkspace[],
): readonly BoardWorkspace[] {
	const active = items.filter((item) => item.state === 'active');
	if (
		previous !== null &&
		previous.length === active.length &&
		previous.every(
			({ workspaceId, name }, index) =>
				workspaceId === active[index]?.workspaceId && name === active[index]?.name,
		)
	)
		return previous;
	return active.map(({ workspaceId, name }) => ({ workspaceId, name }));
}

/** A partial Manage read can rename or hide known rows, but cannot narrow a complete directory. */
export function mergePartialKnownWorkspaces(
	previous: readonly KnownWorkspaceSummary[],
	items: readonly OrganizationWorkspace[],
	hiddenWorkspaceIds: ReadonlySet<string>,
): readonly KnownWorkspaceSummary[] {
	const names = new Map(items.map((workspace) => [workspace.workspaceId, workspace.name]));
	const next = previous
		.filter((workspace) => !hiddenWorkspaceIds.has(workspace.id))
		.map((workspace) => {
			const name = names.get(workspace.id);
			return name === undefined || name === workspace.name ? workspace : { ...workspace, name };
		});
	return next.length === previous.length &&
		next.every((workspace, index) => workspace === previous[index])
		? previous
		: next;
}

export function withoutHiddenBoardWorkspaces(
	previous: readonly BoardWorkspace[] | null,
	hiddenWorkspaceIds: ReadonlySet<string>,
): readonly BoardWorkspace[] | null {
	if (
		previous === null ||
		!previous.some((workspace) => hiddenWorkspaceIds.has(workspace.workspaceId))
	)
		return previous;
	return previous.filter((workspace) => !hiddenWorkspaceIds.has(workspace.workspaceId));
}

const signingKeysDestination = '/me?tab=signing-keys';
function WorkspaceRoute(props: {
	readonly redirectToSigningKeys?: () => void;
	readonly machines?: OrganizationAdminProps['machines'];
	readonly state: Extract<SignInIslandState, { readonly kind: 'organization-admin' }> & {
		readonly navigation?: SignedInNavigationState;
	};
}): ReactElement {
	const { state } = props;
	const [initialDraft] = useState<CreateWorkspaceDraftInput | null>(() =>
		typeof window === 'undefined'
			? null
			: readCreateWorkspaceDraftFromSearch(window.location.search),
	);
	const [createSheetOpen, setCreateSheetOpen] = useState(() => initialDraft !== null);
	const [workspaceName, setWorkspaceName] = useState(() => initialDraft?.name ?? '');
	const [workspaceDescription, setWorkspaceDescription] = useState(
		() => initialDraft?.description ?? '',
	);
	const [knownWorkspaces, setKnownWorkspaces] = useState<readonly KnownWorkspaceSummary[]>([]);
	const knownWorkspacesComplete = useRef(false);

	const [boardWorkspaces, setBoardWorkspaces] = useState<readonly BoardWorkspace[] | null>(null);
	const [tabSlot, setTabSlot] = useState<HTMLDivElement | null>(null);
	const topbarRightSlot = useMemo(
		() => <div ref={setTabSlot} data-workspaces-switch="" className="flex h-full items-stretch" />,
		[],
	);
	const [phoneTabSlot, setPhoneTabSlot] = useState<HTMLDivElement | null>(null);
	const phoneTopbarViewSlot = useMemo(() => <div ref={setPhoneTabSlot} className="contents" />, []);
	const owner = canJoinWorkspacesAsOwnerForState(state);
	const [initialSubTab] = useState(() =>
		readWorkspacesSubTab(typeof window === 'undefined' ? '' : window.location.search),
	);
	// Boards & Inbox is a multi-pane Workbench that uses the full width; Manage keeps the column.
	const routeSearch = useContext(RouteSearch);
	const [localTab, setActiveSubTab] = useState<WorkspacesSubTab>(initialSubTab);
	const activeSubTab = routeSearch
		? routeSearch.tab === 'manage'
			? 'manage'
			: 'boards'
		: localTab;

	const handleWorkspacesChanged = useCallback(
		(
			items: readonly OrganizationWorkspace[],
			meta?: { readonly complete: boolean; readonly hiddenWorkspaceIds: ReadonlySet<string> },
		): void => {
			if (meta?.complete === true) {
				knownWorkspacesComplete.current = true;
				setKnownWorkspaces((previous) => mergeKnownWorkspaces(previous, items));
				setBoardWorkspaces((previous) => mergeBoardWorkspaces(previous, items));
				return;
			}
			setKnownWorkspaces((previous) => {
				if (!knownWorkspacesComplete.current) return mergeKnownWorkspaces(previous, items);
				return mergePartialKnownWorkspaces(previous, items, meta?.hiddenWorkspaceIds ?? new Set());
			});
			if (meta)
				setBoardWorkspaces((previous) =>
					withoutHiddenBoardWorkspaces(previous, meta.hiddenWorkspaceIds),
				);
		},
		[],
	);

	const [manageOpened, setManageOpened] = useState(
		state.navigation === undefined || initialSubTab === 'manage' || createSheetOpen,
	);
	const [directory] = useState(() => createIslandStore(''));

	const store = usePersonLinkStore();
	const { redirectToSigningKeys } = props;
	const legacySigningKeys = routeSearch
		? routeSearch.tab === 'signing-keys'
		: typeof window !== 'undefined' &&
			new URLSearchParams(window.location.search).get('tab') === 'signing-keys';
	const subscribeBoards = useCallback(
		(notify: () => void) => {
			const unsubscribe = directory.subscribe(notify);
			if (legacySigningKeys) {
				if (redirectToSigningKeys) redirectToSigningKeys();
				else location.assign(signingKeysDestination);
				return unsubscribe;
			}
			if (initialDraft && readCreateWorkspaceDraftFromSearch(window.location.search) !== null) {
				if (routeSearch)
					routeSearch.replace({
						createWorkspace: undefined,
						createWorkspaceDescription: undefined,
					});
				else
					window.history.replaceState(
						window.history.state,
						'',
						buildCleanedCreateWorkspaceUrl(window.location),
					);
			}
			if (activeSubTab !== 'boards' || boardWorkspaces !== null || !store) return unsubscribe;
			let active = true;
			void listBoardsDirectory(store.link, owner)
				.catch((): BoardsDirectory => ({ kind: 'unavailable' }))
				.then((result) => {
					if (!active || !store.isActive()) return;
					switch (result.kind) {
						case 'listed':
							handleWorkspacesChanged(result.workspaces, {
								complete: true,
								hiddenWorkspaceIds: new Set(),
							});
							break;
						case 'refused':
							directory.publish(
								'Switchboard could not load this information. Refresh to try again.',
							);
							break;
						case 'unavailable':
							directory.publish('Workspaces are unavailable. Refresh to try again.');
							break;
						default:
							result satisfies never;
					}
				});
			return (): void => {
				active = false;
				unsubscribe();
			};
		},
		[
			activeSubTab,
			boardWorkspaces,
			store,
			owner,
			handleWorkspacesChanged,
			initialDraft,
			routeSearch,
			directory,
			legacySigningKeys,
			redirectToSigningKeys,
		],
	);
	const directoryStatus = useSyncExternalStore(
		subscribeBoards,
		directory.getSnapshot,
		directory.getSnapshot,
	);
	const handleSubTabChange = useCallback(
		(tab: WorkspacesSubTab): void => {
			if (routeSearch) routeSearch.replace({ tab: tab === 'boards' ? undefined : tab });
			else setActiveSubTab(tab);
			if (tab === 'manage') setManageOpened(true);
			if (routeSearch) return;
			window.history.replaceState(
				window.history.state,
				'',
				urlWithWorkspacesSubTab(window.location, tab),
			);
		},
		[routeSearch],
	);

	const lookupAddMemberCandidate = useCallback(
		(email: string): Promise<WorkspaceMemberCandidateLookup> =>
			lookupWorkspaceMemberCandidate({ organizationId: state.organizationId, email }),
		[state.organizationId],
	);

	const admin =
		manageOpened || activeSubTab === 'manage' ? (
			<ChunkErrorBoundary onRetry={LazyOrganizationAdmin.retry}>
				<Suspense fallback={<ManageLoading />}>
					<LazyOrganizationAdmin
						machines={props.machines}
						organizationId={state.organizationId}
						organizationName={state.organizationName}
						{...(state.viewerPersonId === undefined
							? {}
							: { viewerPersonId: state.viewerPersonId })}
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
				</Suspense>
			</ChunkErrorBoundary>
		) : (
			<div id="status" role="status" className="sr-only">
				{directoryStatus}
			</div>
		);
	if (legacySigningKeys) return <></>;
	return state.navigation === undefined ? (
		<CeremonyFrame wide>{admin}</CeremonyFrame>
	) : (
		<LiveSwitchboardShell
			navigation={state.navigation}
			knownWorkspaces={knownWorkspaces}
			topbarRightSlot={topbarRightSlot}
			phoneTopbarViewSlot={phoneTopbarViewSlot}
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
					initialTab={activeSubTab}
					activeTab={activeSubTab}
					topbarSlot={tabSlot}
					phoneTopbarSlot={phoneTabSlot}
					manage={admin}
					organizationId={state.organizationId}
					workspaces={boardWorkspaces}
					ports={signedInPersonLink}
					onTabChange={handleSubTabChange}
				/>
			</AgentBoardsActive.Provider>
		</LiveSwitchboardShell>
	);
}

function SignedInOrganizationAdminRoute({
	state,
	documentEntry,
}: {
	readonly state: Extract<SignInIslandState, { kind: 'signed-in-app' }>;
	readonly documentEntry: boolean;
}): ReactElement | null {
	const router = useRouter({ warn: false });
	const { authOrigin } = state;
	const redirectToSigningKeys = useCallback((): void => {
		if (authOrigin !== undefined || !router)
			location.assign((authOrigin ?? '') + signingKeysDestination);
		else void router.navigate({ to: '/me', search: { tab: 'signing-keys' }, replace: true });
	}, [router, authOrigin]);
	// Updating ?tab=manage revalidates route data without changing how the page opened.
	const [openedAsDocument] = useState(documentEntry);
	const machines = useMemo(
		() =>
			state.navigation.destinations.includes('/machines')
				? {
						href: '/machines',
						...(router && !openedAsDocument
							? {
									onOpenMachines: (): void => {
										void router.navigate({ to: '/machines' });
									},
								}
							: {}),
					}
				: undefined,
		[state.navigation.destinations, router, openedAsDocument],
	);
	if (state.initialRouteContext?.kind !== 'organization-admin') return null;
	const { navigation } = state;
	const { organizationId, organizationName } = navigation.activeOrganization;
	return (
		<OrganizationAdminShellRoute
			machines={machines}
			redirectToSigningKeys={redirectToSigningKeys}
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
const machinesDocumentLink = { href: '/machines' };
export function renderOrganizationAdminIsland(
	state: SignInIslandState,
	documentEntry = false,
): ReactElement | null {
	if (state.kind === 'signed-in-app' && state.initialRouteContext?.kind === 'organization-admin')
		return <SignedInOrganizationAdminRoute state={state} documentEntry={documentEntry} />;
	return state.kind === 'organization-admin' ? <OrganizationAdminShellRoute state={state} /> : null;
}
