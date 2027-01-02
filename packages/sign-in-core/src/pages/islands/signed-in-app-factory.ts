// Initialize the browser schema policy before any runtime UI import.
import '#sign-in-core/pages/islands/zod-without-jit';
import {
	ChunkErrorRecoveryProvider,
	ChunkErrorBoundary,
	lazyChunk,
} from '@agent-collaboration/switchboard-ui';
import type {
	ExtraNavDescriptor as ShellExtraNavDescriptor,
	ExtraNavIcon,
} from '@agent-collaboration/switchboard-ui';
import {
	useQueryErrorResetBoundary,
	QueryClientProvider,
	type QueryClient,
} from '@tanstack/react-query';
import {
	createRootRoute,
	createRoute,
	createRouter,
	useRouter,
	useRouterState,
	type AnyRouter,
	type RouterHistory,
} from '@tanstack/react-router';
import {
	createElement,
	Suspense,
	useMemo,
	useSyncExternalStore,
	useState,
	type MouseEvent as ReactMouseEvent,
	type ComponentType,
	type ReactElement,
} from 'react';

import {
	approvalContinuationSearch,
	approvalsDeeplinkPath,
	parseApprovalsDeeplinkPath,
	isSignedInNavigationPath,
	type PendingApprovalDevice,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import {
	isContributedPagePath,
	signInAssetVersionHeader,
	signedInRouteContextPath,
} from '#sign-in-core/contracts/sign-in-route-bundles';

import { documentBootstrapAnchorMs } from './approval-step-up-freshness';
import { markStartup } from './browser-person-link';
import { hasPrebootTokenForOrganization } from './browser-person-link-ports';
import { createStaleBundleRecovery } from './bundle-recovery/stale-bundle-recovery';
import { SignedInAppShell, signedInPersonLink } from './live-switchboard-shell';
import {
	createSignedInQueryClient,
	pendingMachineLoginsEndpoint,
	signInQueryOptions,
	signInQueryKey,
} from './person-link-query-factories';
import {
	PersonLinkStoreProvider,
	usePersonLinkSnapshot,
	type PersonLinkStore,
} from './person-link-store';
import { prefetchSignedInRouteData } from './route-data-prefetch';
import { RouteTransitionSkeleton } from './route-transition-skeleton';
import {
	signedInRouteAnswerSchema,
	type SignedInAppState,
	type SignedInRouteAnswer,
} from './sign-in-island-state';
import SignedInAppRefusal from './signed-in-app-refusal';
import { RouteSearch, validateRouteSearch } from './signed-in-route-search';
import { createSignedInSession, SessionContext, type SignedInSession } from './signed-in-session';

function ActiveSession({
	store,
	children,
}: {
	readonly store: PersonLinkStore;
	readonly children?: ReactElement;
}): ReactElement | null {
	const { status } = usePersonLinkSnapshot(store);
	return status === 'closed' || status === 'signed-out' ? null : (children ?? null);
}
interface RouteProps {
	readonly state: SignedInAppState;
	readonly documentEntry?: boolean;
	readonly initialStepUpAnchorMs?: number;
}
type RouteView = ComponentType<RouteProps>;
interface ExtraNavDescriptor {
	readonly icon?: ExtraNavIcon;
	readonly label: string;
}
export type RouteContribution =
	| {
			readonly kind: 'spa-route';
			readonly id: string;
			readonly path: string;
			readonly route: RouteView;
			readonly nav?: ExtraNavDescriptor;
	  }
	| {
			readonly kind: 'document-link';
			readonly id: string;
			readonly href: string;
			readonly nav: ExtraNavDescriptor;
	  };

interface NavItem extends ExtraNavDescriptor {
	readonly id: string;
	readonly href: string;
	readonly onClick: (event: MouseEvent) => void;
}

interface SignedInApp {
	readonly session: SignedInSession | undefined;
	readonly queryClient: QueryClient;
	readonly dispose: () => void;
	readonly router: AnyRouter;
	readonly navItems: readonly NavItem[];
}

type RenderRoute = (
	state: SignedInAppState,
	documentEntry?: boolean,
	initialStepUpAnchorMs?: number,
) => ReactElement | null;

function lazyRoute(load: () => Promise<RenderRoute>): {
	readonly preload: () => Promise<{ default: RouteView }>;
	readonly view: RouteView;
} {
	let resolved: RouteView | null = null;
	let pending: Promise<{ default: RouteView }> | undefined;
	function preload(): Promise<{ default: RouteView }> {
		pending ??= load()
			.then((render) => {
				const View = ({
					state,
					documentEntry,
					initialStepUpAnchorMs,
				}: RouteProps): ReactElement | null => render(state, documentEntry, initialStepUpAnchorMs);
				resolved = View;
				return { default: View };
			})
			.catch((error: unknown): never => {
				pending = undefined;
				throw error;
			});
		return pending;
	}
	const LazyView = lazyChunk(preload);
	function Route(props: RouteProps): ReactElement {
		const [View] = useState(() => resolved ?? LazyView);
		return createElement(
			ChunkErrorBoundary,
			{
				onRetry: LazyView.retry,
			},
			createElement(View, props),
		);
	}
	return { preload, view: Route };
}

const coreRoutePreloaders = {
	'/approvals': lazyRoute(async () => (await import('./approvals-island')).renderApprovalsIsland),
	'/me': lazyRoute(async () => (await import('./me-island')).renderMeIsland),
	'/machines': lazyRoute(async () => (await import('./machines-island')).renderMachinesIsland),
	'/people': lazyRoute(async () => (await import('./people-island')).renderPeopleIsland),
	'/organization-admin': lazyRoute(
		async () => (await import('./organization-admin-island')).renderOrganizationAdminIsland,
	),
};

const WARMUP_INTERACTION_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'pointermove'] as const;

// Only warm code. Admission and every piece of session data still belong to the loader.
function preloadRouteChunks(path: string): void {
	if (!isSignedInNavigationPath(path) && path !== '/organization-admin') return;
	void coreRoutePreloaders[path].preload().catch(() => undefined);
	if (path === '/organization-admin') {
		void import('./organization-workspaces-tabs')
			.then((tabs) => tabs.prefetchWorkspaceBoards())
			.catch(() => undefined);
	}
}

const approvals = coreRoutePreloaders['/approvals'].view;
const coreRoutes = [
	{
		path: '/me',
		title: 'Security',
		route: coreRoutePreloaders['/me'].view,
	},
	{
		path: '/machines',
		title: 'Machines',
		route: coreRoutePreloaders['/machines'].view,
	},
	{
		path: '/people',
		title: 'People',
		route: coreRoutePreloaders['/people'].view,
	},
	{ path: '/approvals', title: 'Approvals', route: approvals },
	{ path: '/approvals/$requestId', title: 'Approvals', route: approvals },
	{
		path: '/organization-admin',
		title: 'Workspaces',
		route: coreRoutePreloaders['/organization-admin'].view,
	},
] as const;

function correspondsTo(state: SignedInAppState, pathname: string, routeId?: string): boolean {
	const context = state.initialRouteContext;
	if (context?.kind === 'contribution') return routeId === context.id;
	if (routeId !== undefined) return false;
	const { page, focusedApprovalId } = state.navigation;
	return (
		pathname === (focusedApprovalId === undefined ? page : approvalsDeeplinkPath(focusedApprovalId))
	);
}

type SignedInRouteLoadResult = SignedInRouteAnswer | { readonly kind: 'reloading' };
interface AdmissionOptions {
	readonly isStaleAssetVersion?: (version: string | null) => boolean;
	readonly href: string;
	readonly signal: AbortSignal;
	readonly replaceDocument: (href: string) => void;
	readonly routeId?: string;
	readonly authOrigin?: string;
}

export async function loadSignedInRoute({
	href,
	signal,
	replaceDocument,
	isStaleAssetVersion,
	routeId,
	authOrigin,
}: AdmissionOptions): Promise<SignedInRouteLoadResult> {
	const pathname = href.split('?')[0] ?? '';
	const target = parseApprovalsDeeplinkPath(pathname);
	if (target.kind === 'refused') return { kind: 'refused' };
	const response = await fetch(signedInRouteContextPath + '?route=' + encodeURIComponent(href), {
		credentials: 'same-origin',
		cache: 'no-store',
		redirect: 'manual',
		signal,
	});
	const continuation =
		target.kind === 'deeplink' ? approvalContinuationSearch(target.requestId) : '';
	const signInLocation =
		authOrigin === undefined
			? '/sign-in' + continuation
			: '/auth/login?returnTo=' + encodeURIComponent(href);
	if (response.status === 401 || response.status === 303 || response.type === 'opaqueredirect') {
		if (!signal.aborted) replaceDocument(signInLocation);
		return { kind: 'signed-out', signInLocation };
	}
	const replaceIfStale = (): boolean => {
		if (signal.aborted || !isStaleAssetVersion?.(response.headers.get(signInAssetVersionHeader)))
			return false;
		replaceDocument(href);
		return true;
	};
	if (response.status === 200 && replaceIfStale()) return { kind: 'reloading' };
	const answer = signedInRouteAnswerSchema.parse(await response.json());
	if (
		response.status === 403 &&
		answer.kind === 'redirect' &&
		/^\/owner-ready(?:\?|$)/u.test(answer.location)
	) {
		if (!signal.aborted) replaceDocument(answer.location);
		return answer;
	}
	if (response.status === 403 && answer.kind === 'refused') {
		return replaceIfStale() ? { kind: 'reloading' } : answer;
	}
	if (
		response.status !== 200 ||
		answer.kind !== 'signed-in-app' ||
		!correspondsTo(answer, pathname, routeId)
	)
		throw new Error('Invalid route response');
	return answer;
}

/** Only `/approvals` carries the pending machine logins, so other pages read its route context. */
async function readPendingLogins(signal: AbortSignal): Promise<readonly PendingApprovalDevice[]> {
	const response = await fetch(signedInRouteContextPath + '?route=%2Fapprovals', {
		credentials: 'same-origin',
		cache: 'no-store',
		redirect: 'manual',
		signal,
	});
	// Leaving a signed-out session belongs to route admission above, never to a badge.
	const answer =
		response.status === 200 ? signedInRouteAnswerSchema.parse(await response.json()) : null;
	if (answer?.kind !== 'signed-in-app') throw new Error('Pending machine logins unavailable');
	return answer.navigation.pendingDevices ?? [];
}

function isPrimaryClick(event: MouseEvent): boolean {
	return (
		!event.defaultPrevented &&
		event.button === 0 &&
		!event.metaKey &&
		!event.ctrlKey &&
		!event.shiftKey &&
		!event.altKey
	);
}

function refusalCard(navigate?: (href: string) => void): ReactElement {
	const onClick = (event: ReactMouseEvent<HTMLAnchorElement>): void => {
		if (!navigate || event.defaultPrevented || !isPrimaryClick(event.nativeEvent)) return;
		event.preventDefault();
		navigate('/me');
	};
	return createElement(SignedInAppRefusal, navigate ? { onClick } : {});
}

function refusal(): ReactElement {
	return refusalCard();
}

interface AppOptions {
	readonly assetVersion?: string;
	readonly fetchAssetVersion?: () => Promise<string | null>;
	readonly reload?: () => void;
	readonly initialState?: SignedInAppState;
	readonly history?: RouterHistory;
	readonly extraRoutes?: readonly RouteContribution[];
	readonly assignDocument?: (href: string) => void;
	readonly replaceDocument?: (href: string) => void;
}

export function createSignedInApp(options: AppOptions = {}): SignedInApp {
	const {
		extraRoutes = [],
		initialState,
		history,
		assignDocument = (href: string): void => location.assign(href),
		replaceDocument = (href: string): void => location.replace(href),
	} = options;
	const reloadDocument = options.reload ?? (() => location.reload());
	const bundleRecovery = createStaleBundleRecovery({
		currentVersion: options.assetVersion,
		reload: reloadDocument,
		fetchVersion: options.fetchAssetVersion,
		pathname: () => router.state.location.pathname,
	});
	const chunkErrorRecovery = {
		onReload: bundleRecovery.reloadNow,
		onFailure: (): void => {
			void bundleRecovery.reportChunkLoadFailure();
		},
	};
	const authOrigin = initialState?.authOrigin;
	const appOrigin = initialState?.appOrigin;
	const stepUpAnchors = new WeakMap<object, number>();
	let initialCode: Promise<unknown> | undefined;
	if (initialState) {
		stepUpAnchors.set(initialState, documentBootstrapAnchorMs(Date.now));
		// Leave secondary chunks off the initial render path until their views need them.
		const page = initialState.navigation.page;
		if (
			initialState.initialRouteContext?.kind !== 'contribution' &&
			(isSignedInNavigationPath(page) || page === '/organization-admin')
		) {
			const search =
				history?.location.search ?? (typeof window === 'undefined' ? '' : window.location.search);
			const tab = new URLSearchParams(search).get('tab');
			initialCode = Promise.all([
				coreRoutePreloaders[page].preload(),
				page === '/organization-admin' && tab !== 'manage' && tab !== 'signing-keys'
					? import('./organization-workspaces-tabs').then((tabs) => tabs.prefetchWorkspaceBoards())
					: undefined,
			]).catch(() => undefined);
		}
	}
	const routes: { path: string; title: string; route: RouteView; id?: string }[] =
		coreRoutes.filter((route) => authOrigin === undefined || route.path !== '/me');
	const ids = new Set<string>(coreRoutes.map((entry) => entry.path));
	const destinations = new Set<string>(ids);
	for (const item of extraRoutes) {
		if (!item.id || ids.has(item.id)) throw new Error('Duplicate or empty route id');
		ids.add(item.id);
		const destination = item.kind === 'document-link' ? item.href : item.path;
		if (!destination || destinations.has(destination))
			throw new Error('Duplicate or empty route destination');
		destinations.add(destination);
		if (item.kind === 'spa-route') {
			if (!isContributedPagePath(item.path)) throw new Error('Invalid route path');
			routes.push({
				path: item.path,
				title: item.nav?.label ?? item.id,
				route: item.route,
				id: item.id,
			});
		}
	}

	const queryClient = createSignedInQueryClient();
	let session: SignedInSession | undefined;
	let activeNavigation = initialState?.navigation;
	let disposed = false;
	function start(navigation: SignedInNavigationState): SignedInSession {
		activeNavigation = navigation;
		return createSignedInSession({
			bundleRecovery,
			navigation,
			ports: signedInPersonLink,
			queryClient,
			// The document's CSP admits Central only when it was served with Central's origin.
			...(initialState?.centralWebSocketOrigin === null ? {} : { readPendingLogins }),
			assignDocument,
			replaceDocument,
			pathname: () => router.state.location.pathname,
			returnTo: () => router.state.location.pathname + router.state.location.searchStr,
			...(authOrigin === undefined ? {} : { authOrigin }),
		});
	}
	function seedPendingLogins(navigation: SignedInNavigationState): void {
		if (session === undefined || navigation.pendingDevices === undefined) return;
		queryClient.setQueryData(
			signInQueryKey(
				session.store.getSnapshot().sessionGeneration,
				pendingMachineLoginsEndpoint,
				{},
			),
			navigation.pendingDevices,
		);
	}
	function revalidate(event: PageTransitionEvent): void {
		if (!event.persisted) return;
		session?.store.close();
		queryClient.clear();
		reloadDocument();
	}
	let idleId: number | undefined;
	let scheduled = false;
	let waitingForInteraction = false;
	function removeWarmupInteractionListeners(): void {
		if (!waitingForInteraction) return;
		waitingForInteraction = false;
		if (typeof window === 'undefined') return;
		for (const eventName of WARMUP_INTERACTION_EVENTS) {
			window.removeEventListener(eventName, onFirstInteraction, { capture: true });
		}
	}
	function cancelWarmup(): void {
		removeWarmupInteractionListeners();
		if (idleId !== undefined) window.cancelIdleCallback(idleId);
		idleId = undefined;
		if (typeof document !== 'undefined')
			document.removeEventListener('visibilitychange', cancelWarmup);
	}
	function onFirstInteraction(): void {
		removeWarmupInteractionListeners();
		if (!canWarm() || disposed) {
			cancelWarmup();
			return;
		}
		const sibling = '/organization-admin';
		idleId = window.requestIdleCallback((deadline) => {
			cancelWarmup();
			if (canWarm() && deadline.timeRemaining() > 0 && queryClient.isFetching() === 0)
				void coreRoutePreloaders[sibling].preload().catch(() => undefined);
		});
	}
	function canWarm(): boolean {
		return (
			!disposed &&
			session?.store.isActive() === true &&
			document.visibilityState === 'visible' &&
			navigator.onLine &&
			!(
				'connection' in navigator &&
				typeof navigator.connection === 'object' &&
				navigator.connection !== null &&
				'saveData' in navigator.connection &&
				navigator.connection.saveData === true
			)
		);
	}
	function dispose(): void {
		cancelWarmup();
		if (disposed) return;
		disposed = true;
		if (typeof window !== 'undefined') window.removeEventListener('pageshow', revalidate);
		session?.store.close();
		queryClient.clear();
	}
	// StrictMode detaches and immediately reattaches the same shell. Only the
	// last subscriber leaving for good should retire this app's session.
	let shellMounted = false;
	let shellReaders = 0;
	function subscribeShell(): () => void {
		if (!shellMounted) {
			shellMounted = true;
			markStartup('shell-mounted');
		}
		shellReaders += 1;
		return () => {
			shellReaders -= 1;
			queueMicrotask(() => {
				if (shellReaders === 0) dispose();
			});
		};
	}
	const isDisposed = (): boolean => disposed;
	function Shell(): ReactElement {
		useSyncExternalStore(subscribeShell, isDisposed, isDisposed);
		const router = useRouter();
		const { reset } = useQueryErrorResetBoundary();
		const match = useRouterState({ select: (state) => state.matches.at(-1) });
		const search = useMemo(
			() => validateRouteSearch(match?.routeId ?? '', match?.search ?? {}),
			[match?.routeId, match?.search],
		);
		const searchControl = useMemo(
			() => ({
				...search,
				replace: (patch: Record<string, string | undefined>): void => {
					void router.navigate({
						replace: true,
						to: router.state.location.pathname,
						search: { ...router.state.location.search, ...patch },
						hash: router.state.location.hash,
					});
				},
			}),
			[router, search],
		);

		const data: unknown = match?.loaderData;
		const reloading =
			typeof data === 'object' && data !== null && 'kind' in data && data.kind === 'reloading';
		const answer = useMemo(() => signedInRouteAnswerSchema.safeParse(data).data, [data]);
		const route = routes.find((entry) => entry.path === match?.routeId);
		const [lastValidNavigation, setLastValidNavigation] = useState<SignedInNavigationState | null>(
			initialState?.navigation ?? null,
		);
		const admitted =
			match?.status === 'success' && route && answer?.kind === 'signed-in-app' ? answer : null;
		const requestedTab = search.tab;
		const defaultFullBleed =
			admitted !== null &&
			route !== undefined &&
			(route.path.startsWith('/approvals') ||
				(route.path === '/organization-admin' &&
					(requestedTab === undefined || requestedTab === 'boards')));
		// Retain only shell navigation across a refusal. Never reuse the previous route view.
		if (admitted && admitted.navigation !== lastValidNavigation)
			setLastValidNavigation(admitted.navigation);
		const navigation = admitted?.navigation ?? lastValidNavigation;
		if (!navigation || !session)
			return reloading ? createElement(RouteTransitionSkeleton) : refusal();
		const onNavigate = (href: string): void => {
			if (authOrigin !== undefined && /^\/(?:me|device)(?:\?|$)/u.test(href)) {
				assignDocument(new URL(href, authOrigin).href);
				return;
			}
			if (
				appOrigin !== undefined &&
				appOrigin !== location.origin &&
				/^\/(?:approvals|organization-admin|people|machines)(?:\/|\?|$)/u.test(href)
			) {
				assignDocument(new URL(href, appOrigin).href);
				return;
			}
			const destination = new URL(href, location.origin);
			// `/device` is its own document, on whichever origin signs people in.
			if (destination.origin !== location.origin || destination.pathname === '/device') {
				assignDocument(href);
				return;
			}
			void router.navigate({
				to: destination.pathname,
				search: Object.fromEntries(destination.searchParams),
				hash: destination.hash.slice(1),
			});
		};
		const extraNavItems: ShellExtraNavDescriptor[] = [];
		for (const item of extraRoutes) {
			if (item.nav === undefined) continue;
			const descriptor = {
				id: item.id,
				label: item.nav.label,
				...(item.nav.icon === undefined ? {} : { icon: item.nav.icon }),
			};
			if (item.kind === 'document-link') {
				extraNavItems.push({ ...descriptor, kind: 'document', href: item.href, active: false });
			} else {
				extraNavItems.push({
					...descriptor,
					kind: 'spa',
					href: item.path,
					active: admitted !== null && match?.routeId === item.path,
					onSelect: (_id: string, href: string): void => onNavigate(href),
				});
			}
		}
		// Cold Workspaces documents also enter through the signed-in router.
		const documentEntry = match?.loaderData === initialState;
		const initialStepUpAnchorMs =
			data && typeof data === 'object' ? stepUpAnchors.get(data) : undefined;
		const frame = createElement(
			SignedInAppShell,
			{
				navigation,
				defaultFullBleed,
				...(authOrigin === undefined ? {} : { authOrigin }),
				...(appOrigin === undefined ? {} : { appOrigin }),
				personLink: signedInPersonLink,
				onPreloadRoute: preloadRouteChunks,
				onNavigate,
				...(extraNavItems.length > 0 ? { extraNavItems } : {}),
			},
			admitted && route
				? createElement(
						RouteSearch.Provider,
						{ value: searchControl },

						createElement(
							ChunkErrorBoundary,
							{
								resetKey: match?.id,
								onRetry: reset,
							},
							createElement(
								Suspense,
								{ fallback: createElement(RouteTransitionSkeleton) },
								createElement(route.route, {
									state: admitted,
									key: match?.id,
									...(route.path === '/organization-admin' || route.path.startsWith('/approvals')
										? { documentEntry }
										: {}),
									...(route.path.startsWith('/approvals') && initialStepUpAnchorMs !== undefined
										? { initialStepUpAnchorMs }
										: {}),
								}),
							),
						),
					)
				: reloading
					? createElement(RouteTransitionSkeleton)
					: refusalCard(onNavigate),
		);
		return createElement(
			QueryClientProvider,
			{ client: queryClient },
			createElement(
				SessionContext.Provider,
				{ value: session },
				createElement(
					PersonLinkStoreProvider,
					{ value: session.store },
					createElement(
						ActiveSession,
						{ store: session.store },
						createElement(ChunkErrorRecoveryProvider, { value: chunkErrorRecovery }, frame),
					),
				),
			),
		);
	}

	let lastLocation: { pathname: string; searchStr: string } | undefined;
	let bootstrap = initialState;
	const root = createRootRoute({
		component: Shell,
		notFoundComponent: refusal,
		errorComponent: refusal,
	});
	const children = routes.map((entry) =>
		createRoute({
			getParentRoute: () => root,
			path: entry.path,
			validateSearch: (search: Record<string, unknown>) => validateRouteSearch(entry.path, search),
			shouldReload: ({ cause, location }) => {
				if (cause !== 'stay') return true;
				if (entry.path === '/me') return false;

				const before = lastLocation;
				if (
					!before ||
					before.pathname !== location.pathname ||
					before.searchStr === location.searchStr
				)
					return true;
				const key =
					entry.path === '/organization-admin' ? 'tab' : entry.path === '/machines' ? 'view' : null;
				if (!key) return true;
				const previous = new URLSearchParams(before.searchStr);
				const next = new URLSearchParams(location.searchStr);
				previous.delete(key);
				next.delete(key);
				return previous.toString() !== next.toString();
			},
			loader: async ({
				location: destination,
				abortController,
			}): Promise<SignedInRouteLoadResult> => {
				if (disposed || session?.store.isActive() === false) return { kind: 'refused' };
				const first = bootstrap;
				bootstrap = undefined;
				if (!first && entry.id === undefined)
					preloadRouteChunks(entry.path === '/approvals/$requestId' ? '/approvals' : entry.path);
				if (first && correspondsTo(first, destination.pathname, entry.id)) {
					await initialCode;
					return disposed || abortController.signal.aborted || session?.store.isActive() === false
						? { kind: 'refused' }
						: first;
				}
				const href = destination.pathname + destination.searchStr;
				const generation = session?.store.getSnapshot().sessionGeneration ?? 0;
				const key = signInQueryKey(generation, signedInRouteContextPath, { href });
				const requestStartedAtMs = Date.now();
				const answer = await queryClient.fetchQuery(
					signInQueryOptions(key, () =>
						loadSignedInRoute({
							href,
							...(authOrigin === undefined ? {} : { authOrigin }),
							signal: abortController.signal,
							isStaleAssetVersion: bundleRecovery.isStaleVersion,
							replaceDocument: (url) => {
								if (url.startsWith('/sign-in') && session) session.leave(url);
								else replaceDocument(url);
							},
							...(entry.id === undefined ? {} : { routeId: entry.id }),
						}),
					),
				);
				// Concurrent loaders can resume in either order for the same answer.
				if (answer.kind === 'signed-in-app') {
					const existingAnchor = stepUpAnchors.get(answer) ?? requestStartedAtMs;
					stepUpAnchors.set(answer, Math.min(existingAnchor, requestStartedAtMs));
				}
				if (disposed || abortController.signal.aborted) return { kind: 'refused' };
				if (answer.kind === 'signed-in-app' && !session) session = start(answer.navigation);
				if (
					answer.kind === 'signed-in-app' &&
					activeNavigation &&
					(answer.navigation.personId !== activeNavigation.personId ||
						answer.navigation.activeOrganization.organizationId !==
							activeNavigation.activeOrganization.organizationId)
				) {
					session?.switchOrganization();
					return { kind: 'refused' };
				}
				if (answer.kind === 'signed-in-app') {
					seedPendingLogins(answer.navigation);
					prefetchSignedInRouteData({
						state: answer,
						session,
						nextId: signedInPersonLink.nextId,
						search: destination.searchStr,
					});
				}
				return answer;
			},
		}),
	);
	const router = createRouter({
		routeTree: root.addChildren(children),
		...(history ? { history } : {}),
		defaultGcTime: 0,
		defaultStaleReloadMode: 'blocking',
		defaultPreload: false,
		caseSensitive: true,
		trailingSlash: 'preserve',
	});
	router.subscribe('onBeforeNavigate', cancelWarmup);
	router.subscribe('onResolved', () => {
		lastLocation = router.state.location;
		if (typeof document === 'undefined') return;
		const match = router.state.matches.at(-1);
		document.title = routes.find((entry) => entry.path === match?.routeId)?.title ?? 'Switchboard';
		if (
			scheduled ||
			typeof window === 'undefined' ||
			!window.requestIdleCallback ||
			!window.cancelIdleCallback ||
			!canWarm() ||
			match?.status !== 'success' ||
			signedInRouteAnswerSchema.safeParse(match.loaderData).data?.kind !== 'signed-in-app'
		)
			return;
		scheduled = true;
		// Only warm the small Workspaces entry, without Boards or the editor.
		if (match.routeId === '/organization-admin') return;
		waitingForInteraction = true;
		document.addEventListener('visibilitychange', cancelWarmup);
		for (const eventName of WARMUP_INTERACTION_EVENTS) {
			window.addEventListener(eventName, onFirstInteraction, { capture: true, passive: true });
		}
	});
	const navItems = extraRoutes.flatMap((item): NavItem[] =>
		item.nav === undefined
			? []
			: [
					{
						id: item.id,
						label: item.nav.label,
						...(item.nav.icon === undefined ? {} : { icon: item.nav.icon }),
						href: item.kind === 'spa-route' ? item.path : item.href,
						onClick: (event: MouseEvent): void => {
							if (item.kind === 'document-link' || !isPrimaryClick(event)) return;
							event.preventDefault();
							void router.navigate({ to: item.path });
						},
					},
				],
	);
	if (initialState) {
		session = start(initialState.navigation);
		seedPendingLogins(initialState.navigation);
		if (
			initialState.centralWebSocketOrigin !== null &&
			hasPrebootTokenForOrganization(initialState.navigation.activeOrganization.organizationId)
		)
			session.store.preconnect();
		prefetchSignedInRouteData({
			state: initialState,
			session,
			nextId: signedInPersonLink.nextId,
			search:
				history?.location.search ?? (typeof window === 'undefined' ? '' : window.location.search),
		});
	}
	if (typeof window !== 'undefined') window.addEventListener('pageshow', revalidate);
	return {
		router,
		navItems,
		queryClient,
		get session() {
			return session;
		},
		dispose,
	};
}
