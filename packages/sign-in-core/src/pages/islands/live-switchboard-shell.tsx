import type {
	KnownPasskeySummary,
	KnownWorkspaceSummary,
} from '@agent-collaboration/switchboard-auth-ui';
import {
	Alert,
	AlertDescription,
	Button,
	SwitchboardShell,
	toast,
	type ExtraNavDescriptor,
	type SwitchboardDestination,
} from '@agent-collaboration/switchboard-ui';
import type { ComposeDraftStorage } from '@agent-collaboration/switchboard-ui/compose-draft';
import type { ShellComposeState } from '@agent-collaboration/switchboard-ui/shell';
import {
	createContext,
	useContext,
	useState,
	useSyncExternalStore,
	useCallback,
	useMemo,
	useRef,
	type ReactNode,
	type ReactElement,
} from 'react';

import {
	signOutFailureMessage,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import {
	DeferredAgentSurface,
	type DeferredTaskMemory,
} from '#sign-in-core/pages/islands/agent-surface/deferred-agent-surface';
import { AgentLocationProvider } from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import { mintBrowserUuidV7 } from '#sign-in-core/pages/islands/browser-person-link';
import {
	browserLocalStorage,
	LiveComposeNudgeHost,
} from '#sign-in-core/pages/islands/live-compose-nudge';
import type { PasskeyManagementPorts } from '#sign-in-core/pages/islands/live-security-view';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import type { ComposeRequestSender } from '#sign-in-core/pages/islands/person-link-compose-sender';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import { clearAgentSurfaceForPerson } from './agent-surface/agent-surface-sign-out';
import { personLinkCallPorts } from './browser-person-link-ports';
import {
	createPagePublication,
	noSnapshot,
	usePagePublication,
	type PagePublication,
} from './island-subscriptions';
import type { OrganizationAdminLink } from './organization-admin-calls';
import {
	browserSessionStorage,
	organizationSwitchRefusedWords,
	rememberOrganizationSwitchRefusal,
	setActivePersonOrganization,
	switchPersonOrganization,
	takeOrganizationSwitchRefusal,
} from './organization-switch';
import { usePersonLinkStore } from './person-link-store';
import { SessionContext, postSignOut } from './signed-in-session';
import { sameWaitingApprovalCount, type WaitingApprovalCount } from './waiting-approval-count';

const noStaleBundle = { stale: false, nextVersion: null } as const;
const currentBundle = (): typeof noStaleBundle => noStaleBundle;
const noSubscription = (): (() => void) => () => {};

function lazyComposeSender(
	organizationId: OrganizationId,
	ports: PersonLinkCallPorts,
	link?: OrganizationAdminLink,
	onChunkLoadError?: () => void,
): ComposeRequestSender {
	let sender: Promise<ComposeRequestSender> | undefined;
	return async (request) => {
		sender ??= import('#sign-in-core/pages/islands/person-link-compose-sender')
			.catch((error: unknown): never => {
				onChunkLoadError?.();
				throw error;
			})
			.then(({ createPersonLinkComposeSender }) =>
				createPersonLinkComposeSender({ organizationId, ports, ...(link ? { link } : {}) }),
			)
			.catch((error: unknown): never => {
				sender = undefined;
				throw error;
			});
		return (await sender)(request);
	};
}

export const signedInPersonLink: PersonLinkCallPorts = personLinkCallPorts;

function routeForPage(page: SignedInNavigationState['page']): SwitchboardDestination {
	switch (page) {
		case '/approvals':
		case '/device':
			return 'approvals';
		case '/organization-admin':
			return 'workspaces';
		case '/machines':
			return 'machines';
		case '/people':
			return 'people';
		case '/me':
			return 'security';
		default:
			return page satisfies never;
	}
}

const LIVE_ROUTE_HREFS: Readonly<Partial<Record<SwitchboardDestination, string>>> = {
	approvals: '/approvals',
	workspaces: '/organization-admin',
	machines: '/machines',
	people: '/people',
	security: '/me',
};

interface ShellProps {
	readonly authOrigin?: string;
	readonly appOrigin?: string;
	readonly extraNavItems?: readonly ExtraNavDescriptor[];
	readonly onNavigate?: (href: string) => void;
	readonly onPreloadRoute?: (href: string) => void;
	readonly navigation: SignedInNavigationState;
	readonly children?: ReactNode;
	readonly topbarTitleSlot?: ReactNode;
	readonly topbarRightSlot?: ReactNode;
	readonly phoneTopbarViewSlot?: ReactNode;
	readonly phoneTopbarRightSlot?: ReactNode;
	readonly knownWorkspaces?: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys?: readonly KnownPasskeySummary[];
	readonly passkeyPorts?: Pick<PasskeyManagementPorts, 'list' | 'remove'>;
	/**
	 * The banner's element ID (default `status`). A page whose own content owns `id="status"`
	 * (`/organization-admin`'s `WorkspacesPanel`) names another, so the document has one `#status`.
	 */
	readonly statusElementId?: string;
	/** Lets the page use the full content width (a multi-pane Workbench); off, it keeps a column. */
	readonly fullBleed?: boolean;
	/** Sets the initial width while the lazy route loads, before it publishes its own fullBleed slot. */
	readonly defaultFullBleed?: boolean;
	/** The person's link to central: the composer's default sender posts and nudges over it. */
	readonly personLink?: PersonLinkCallPorts;
	/** Replaces the default person-link sender (tests script central's answer through it). */
	readonly onSendComposeRequest?: ComposeRequestSender;
	/** Where the compose draft is kept; defaults to `window.localStorage`. */
	readonly composeDraftStorage?: ComposeDraftStorage | null;
	/** Mints each send's UUIDv7 operation ID; defaults to the browser's UUIDv7. */
	readonly createOperationId?: () => string;
}

// Route views publish their toolbar and agent bindings to the persistent frame.
// Standalone consumers still own their frame.
type RouteShellSlots = Omit<ShellProps, 'children' | 'defaultFullBleed'>;
type RouteShellStore = PagePublication<RouteShellSlots>;

const slotFields: readonly (keyof RouteShellSlots)[] = [
	'authOrigin',
	'appOrigin',
	'navigation',
	'topbarTitleSlot',
	'topbarRightSlot',
	'phoneTopbarViewSlot',
	'phoneTopbarRightSlot',
	'knownWorkspaces',
	'knownPasskeys',
	'passkeyPorts',
	'statusElementId',
	'fullBleed',
	'personLink',
	'onSendComposeRequest',
	'composeDraftStorage',
	'createOperationId',
	'extraNavItems',
	'onNavigate',
	'onPreloadRoute',
];

function createRouteShellStore(): RouteShellStore {
	return createPagePublication<RouteShellSlots>((current, next) =>
		slotFields.every((field) => Object.is(current[field], next[field])),
	);
}

const RouteShellContext = createContext<RouteShellStore | null>(null);

export function LiveSwitchboardShell(props: ShellProps): ReactElement {
	const store = useContext(RouteShellContext);
	const { children, ...slots } = props;
	usePagePublication(store, slots);
	return store ? <>{children}</> : <SwitchboardFrame {...props} />;
}

export function SignedInAppShell(props: ShellProps): ReactElement {
	const [store] = useState(createRouteShellStore);
	return (
		<RouteShellContext.Provider value={store}>
			<SwitchboardFrame {...props} />
		</RouteShellContext.Provider>
	);
}

const noSlots = (): null => null;
const standalone = () => (): void => {};

function SwitchboardFrame(frame: ShellProps): ReactElement {
	const store = useContext(RouteShellContext);
	const slots = useSyncExternalStore(
		store?.subscribe ?? standalone,
		store?.getSnapshot ?? noSlots,
		noSlots,
	);
	const props = slots?.navigation === frame.navigation ? { ...slots, ...frame } : frame;
	const fullBleed = props.fullBleed ?? frame.defaultFullBleed;
	const { navigation, personLink, onSendComposeRequest } = props;
	const session = useContext(SessionContext);
	const recovery = session?.bundleRecovery;
	const staleBundle = useSyncExternalStore(
		recovery?.subscribe ?? noSubscription,
		recovery?.getSnapshot ?? currentBundle,
		currentBundle,
	);
	const personId = navigation.personId ?? 'anon';
	const activeOrganizationId = navigation.activeOrganization.organizationId;
	const [composeDraftStorage] = useState((): ComposeDraftStorage | null =>
		props.composeDraftStorage === undefined ? browserLocalStorage() : props.composeDraftStorage,
	);
	const sendComposeRequest = useMemo((): ComposeRequestSender | null => {
		if (onSendComposeRequest !== undefined) return onSendComposeRequest;
		if (personLink === undefined) return null;
		return lazyComposeSender(activeOrganizationId, personLink, session?.store.link, () => {
			void session?.bundleRecovery?.reportChunkLoadFailure();
		});
	}, [onSendComposeRequest, personLink, activeOrganizationId, session]);
	const [status] = useState((): string =>
		takeOrganizationSwitchRefusal(browserSessionStorage()) ? organizationSwitchRefusedWords : '',
	);
	const readPendingLogins = session?.readPendingLogins;
	const sharedStore = usePersonLinkStore();
	const [observedApprovals, setObservedApprovals] = useState<WaitingApprovalCount>({
		kind: 'unknown',
	});
	const canApproveMachines = navigation.showMachines === true;
	// Let a deep link mount its direct read first. The badge then joins the page's list queries.
	const waitingForFocus =
		navigation.focusedApprovalId !== undefined &&
		store !== null &&
		slots?.navigation !== navigation;
	const subscribeWaitingApprovals = useCallback((): (() => void) => {
		if (
			waitingForFocus ||
			readPendingLogins === undefined ||
			sharedStore?.getSnapshot().organizationId !== activeOrganizationId
		)
			return () => {};
		let active = true;
		let stop: (() => void) | undefined;
		void import('./waiting-approval-observer')
			.then(({ observeWaitingApprovals }): void => {
				if (!active) return;
				stop = observeWaitingApprovals({
					store: sharedStore,
					...(canApproveMachines
						? {
								readPendingLogins,
								...(navigation.pendingDevices
									? { initialPendingLogins: navigation.pendingDevices }
									: {}),
							}
						: {}),
					onCount: (next): void =>
						setObservedApprovals((current) =>
							sameWaitingApprovalCount(current, next) ? current : next,
						),
				});
			})
			// The badge keeps what it last knew; the next page tries again.
			.catch(() => undefined);
		return (): void => {
			active = false;
			stop?.();
		};
	}, [
		waitingForFocus,
		navigation.pendingDevices,
		canApproveMachines,
		readPendingLogins,
		sharedStore,
		activeOrganizationId,
	]);
	useSyncExternalStore(subscribeWaitingApprovals, noSnapshot, noSnapshot);
	const pendingLogins = navigation.pendingDevices?.length;
	const waitingApprovals: WaitingApprovalCount =
		observedApprovals.kind === 'unknown' && pendingLogins !== undefined
			? { kind: 'counted', count: pendingLogins, incomplete: true }
			: observedApprovals;
	const [composeState, setComposeState] = useState<ShellComposeState>('closed');
	const [signOutError, setSignOutError] = useState<string | null>(null);
	const switchingRef = useRef(false);
	const signOutPendingRef = useRef(false);
	const [taskMemory, setTaskMemory] = useState<DeferredTaskMemory | null>(null);

	const visibleRoutes: SwitchboardDestination[] = ['approvals'];
	if (navigation.showOrganizationAdmin) visibleRoutes.push('workspaces');
	if (navigation.destinations.includes('/machines')) visibleRoutes.push('machines');
	if (navigation.destinations.includes('/people')) visibleRoutes.push('people');
	if (navigation.destinations.includes('/me')) visibleRoutes.push('security');

	function handleSelectOrganization(organizationId: string): void {
		if (switchingRef.current || organizationId === navigation.activeOrganization.organizationId) {
			return;
		}
		switchingRef.current = true;
		session?.store.close();
		void switchPersonOrganization(organizationId, {
			setActive: setActivePersonOrganization,
			replace: (): void => (session ? session.switchOrganization() : location.assign('/approvals')),
			showRefusal: (): void => rememberOrganizationSwitchRefusal(browserSessionStorage()),
		});
	}

	function handleSignOut(): void {
		if (signOutPendingRef.current) return;
		signOutPendingRef.current = true;
		setSignOutError(null);
		const signOut =
			session?.signOut() ??
			postSignOut(fetch).then(() => {
				try {
					clearAgentSurfaceForPerson({
						taskMemory,
						storage: browserLocalStorage(),
						personId,
						clearComposeDrafts: true,
						knownOrganizationIds: navigation.choices.map((choice) => choice.organizationId),
					});
				} finally {
					location.replace('/sign-in');
				}
			});
		void signOut.catch((): void => {
			signOutPendingRef.current = false;
			setSignOutError(signOutFailureMessage);
			toast.error(signOutFailureMessage);
		});
	}

	const accountEmail = navigation.accountEmail ?? '';
	const documentAppOrigin =
		props.appOrigin !== undefined && props.appOrigin !== location.origin
			? props.appOrigin
			: undefined;
	const accountName = accountEmail.includes('@')
		? (accountEmail.split('@')[0] ?? 'Account')
		: 'Account';
	const bannerText = status.length > 0 ? status : (signOutError ?? '');

	return (
		<AgentLocationProvider key={`${personId}:${activeOrganizationId}`}>
			<DeferredAgentSurface
				{...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
				navigation={navigation}
				{...(taskMemory === null ? {} : { taskMemory })}
				onMemoryReady={session?.rememberTasks ?? setTaskMemory}
				knownPasskeys={props.knownPasskeys ?? []}
				knownWorkspaces={props.knownWorkspaces ?? []}
				{...(props.passkeyPorts ? { passkeyPorts: props.passkeyPorts } : {})}
				{...(personLink ? { personLink } : {})}
			>
				{(shellSlots) => (
					<SwitchboardShell
						{...shellSlots}
						topbarTitleSlot={props.topbarTitleSlot}
						topbarRightSlot={props.topbarRightSlot}
						phoneTopbarViewSlot={props.phoneTopbarViewSlot}
						phoneTopbarRightSlot={props.phoneTopbarRightSlot}
						composeState={composeState}
						organizationName={navigation.activeOrganization.organizationName}
						activeRoute={routeForPage(navigation.page)}
						visibleRoutes={visibleRoutes}
						routeHrefs={{
							...LIVE_ROUTE_HREFS,
							...(props.authOrigin === undefined ? {} : { security: props.authOrigin + '/me' }),
							...(documentAppOrigin === undefined
								? {}
								: {
										approvals: documentAppOrigin + '/approvals',
										machines: documentAppOrigin + '/machines',
										people: documentAppOrigin + '/people',
										workspaces: documentAppOrigin + '/organization-admin',
									}),
						}}
						{...(props.authOrigin === undefined
							? {}
							: {
									securityMenuItem: { kind: 'document', href: props.authOrigin + '/me' } as const,
								})}
						{...(props.extraNavItems === undefined ? {} : { extraNavItems: props.extraNavItems })}
						{...(fullBleed === undefined ? {} : { fullBleed })}
						{...(waitingApprovals.kind === 'unknown'
							? {}
							: {
									pendingApprovalCount: waitingApprovals.count,
									pendingApprovalCountIncomplete: waitingApprovals.incomplete,
								})}
						account={{
							name: accountName,
							email: accountEmail,
							roleLabel: navigation.activeOrganization.role === 'owner' ? 'Owner' : 'Member',
						}}
						organizations={navigation.choices.map((choice) => ({
							id: choice.organizationId,
							name: choice.organizationName,
							roleLabel: choice.role === 'owner' ? 'Owner' : 'Member',
						}))}
						activeOrganizationId={navigation.activeOrganization.organizationId}
						onSelectOrganization={handleSelectOrganization}
						onPreloadRoute={(route): void => {
							if (
								route === 'security'
									? props.authOrigin !== undefined
									: documentAppOrigin !== undefined
							)
								return;
							const href = LIVE_ROUTE_HREFS[route];
							if (href) props.onPreloadRoute?.(href);
						}}
						onSelectRoute={(route): void => {
							const href = LIVE_ROUTE_HREFS[route];
							if (href === undefined) return;
							if (props.onNavigate) props.onNavigate(href);
							else location.assign(href);
						}}
						onSignOut={handleSignOut}
						banner={
							<div
								data-sb-shell-banner=""
								id={props.statusElementId ?? 'status'}
								role="status"
								aria-live="polite"
								className="space-y-2 empty:hidden"
							>
								{staleBundle.stale ? (
									<Alert>
										<div className="w-full">
											<AlertDescription>
												<div className="flex flex-wrap items-center justify-between gap-2">
													<span>
														A new version of Switchboard is available. Reload this page to continue.
													</span>
													<Button
														type="button"
														variant="outline"
														size="sm"
														onClick={recovery?.reloadNow}
													>
														Reload page
													</Button>
												</div>
											</AlertDescription>
										</div>
									</Alert>
								) : null}
								{bannerText.length > 0 ? (
									<Alert variant="destructive">
										<AlertDescription>{bannerText}</AlertDescription>
									</Alert>
								) : null}
							</div>
						}
					>
						<LiveComposeNudgeHost
							key={`${personId}:${activeOrganizationId}`}
							personId={personId}
							organizationId={activeOrganizationId}
							storage={composeDraftStorage}
							sendComposeRequest={sendComposeRequest}
							onComposeStateChange={setComposeState}
							createOperationId={props.createOperationId ?? personLink?.nextId ?? mintBrowserUuidV7}
						>
							{props.children}
						</LiveComposeNudgeHost>
					</SwitchboardShell>
				)}
			</DeferredAgentSurface>
		</AgentLocationProvider>
	);
}
