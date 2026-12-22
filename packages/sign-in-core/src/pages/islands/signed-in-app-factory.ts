import type {
	ExtraNavDescriptor as ShellExtraNavDescriptor,
	ExtraNavIcon,
} from '@agent-collaboration/switchboard-ui';

import '#sign-in-core/pages/islands/zod-without-jit';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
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
	lazy,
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
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import {
	isContributedPagePath,
	signedInRouteContextPath,
} from '#sign-in-core/contracts/sign-in-route-bundles';

import { documentBootstrapAnchorMs } from './approval-step-up-freshness';
import { hasPrebootTokenForOrganization } from './browser-person-link-ports';
import { SignedInAppShell, signedInPersonLink } from './live-switchboard-shell';
import {
	createSignedInQueryClient,
	signInQueryOptions,
	signInQueryKey,
} from './person-link-query-factories';
import {
	PersonLinkStoreProvider,
	usePersonLinkSnapshot,
	type PersonLinkStore,
} from './person-link-store';
import { RouteTransitionSkeleton } from './route-transition-skeleton';
import {
	signedInRouteAnswerSchema,
	type SignedInAppState,
	type SignedInRouteAnswer,
} from './sign-in-island-state';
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
type RouteView = ComponentType<{
	readonly state: SignedInAppState;
	readonly documentEntry?: boolean;
	readonly initialStepUpAnchorMs?: number;
}>;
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

function lazyRoute(
	load: () => Promise<
		(
			state: SignedInAppState,
			documentEntry?: boolean,
			initialStepUpAnchorMs?: number,
		) => ReactElement | null
	>,
): RouteView {
	return lazy(async () => {
		const render = await load();
		return {
			default: ({
				state,
				documentEntry,
				initialStepUpAnchorMs,
			}: {
				readonly state: SignedInAppState;
				readonly documentEntry?: boolean;
				readonly initialStepUpAnchorMs?: number;
			}): ReactElement | null => render(state, documentEntry, initialStepUpAnchorMs),
		};
	});
}

const coreRoutePreloaders = {
	'/approvals': async () => (await import('./approvals-island')).renderApprovalsIsland,
	'/me': async () => (await import('./me-island')).renderMeIsland,
	'/machines': async () => (await import('./machines-island')).renderMachinesIsland,
	'/people': async () => (await import('./people-island')).renderPeopleIsland,
	'/organization-admin': async () =>
		(await import('./organization-admin-island')).renderOrganizationAdminIsland,
};
const approvals = lazyRoute(coreRoutePreloaders['/approvals']);
const coreRoutes = [
	{
		path: '/me',
		title: 'Security',
		route: lazyRoute(coreRoutePreloaders['/me']),
	},
	{
		path: '/machines',
		title: 'Machines',
		route: lazyRoute(coreRoutePreloaders['/machines']),
	},
	{
		path: '/people',
		title: 'People',
		route: lazyRoute(coreRoutePreloaders['/people']),
	},
	{ path: '/approvals', title: 'Approvals', route: approvals },
	{ path: '/approvals/$requestId', title: 'Approvals', route: approvals },
	{
		path: '/organization-admin',
		title: 'Workspaces',
		route: lazyRoute(coreRoutePreloaders['/organization-admin']),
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

interface AdmissionOptions {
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
	routeId,
	authOrigin,
}: AdmissionOptions): Promise<SignedInRouteAnswer> {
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
	const answer = signedInRouteAnswerSchema.parse(await response.json());
	if (
		response.status === 403 &&
		answer.kind === 'redirect' &&
		/^\/owner-ready(?:\?|$)/u.test(answer.location)
	) {
		if (!signal.aborted) replaceDocument(answer.location);
		return answer;
	}
	if (response.status === 403 && answer.kind === 'refused') return answer;
	if (
		response.status !== 200 ||
		answer.kind !== 'signed-in-app' ||
		!correspondsTo(answer, pathname, routeId)
	)
		throw new Error('Invalid route response');
	return answer;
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

const LazyRefusal = lazy(() => import('./signed-in-app-refusal'));

function refusalCard(navigate?: (href: string) => void): ReactElement {
	const onClick = (event: ReactMouseEvent<HTMLAnchorElement>): void => {
		if (!navigate || event.defaultPrevented || !isPrimaryClick(event.nativeEvent)) return;
		event.preventDefault();
		navigate('/me');
	};
	return createElement(
		Suspense,
		{ fallback: null },
		createElement(LazyRefusal, navigate ? { onClick } : {}),
	);
}

function refusal(): ReactElement {
	return refusalCard();
}

interface AppOptions {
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
	const authOrigin = initialState?.authOrigin;
	const appOrigin = initialState?.appOrigin;
	const stepUpAnchors = new WeakMap<object, number>();
	if (initialState) {
		stepUpAnchors.set(initialState, documentBootstrapAnchorMs(Date.now));
		const page = initialState.navigation.page;
		if (
			initialState.initialRouteContext?.kind !== 'contribution' &&
			(isSignedInNavigationPath(page) || page === '/organization-admin')
		) {
			void coreRoutePreloaders[page]().catch(() => undefined);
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
			navigation,
			ports: signedInPersonLink,
			queryClient,
			assignDocument,
			replaceDocument,
			pathname: () => router.state.location.pathname,
			returnTo: () => router.state.location.pathname + router.state.location.searchStr,
			...(authOrigin === undefined ? {} : { authOrigin }),
		});
	}
	function revalidate(event: PageTransitionEvent): void {
		if (!event.persisted) return;
		session?.store.close();
		queryClient.clear();
		if (options.reload) options.reload();
		else location.reload();
	}
	function dispose(): void {
		if (disposed) return;
		disposed = true;
		if (typeof window !== 'undefined') window.removeEventListener('pageshow', revalidate);
		session?.store.close();
		queryClient.clear();
	}
	// StrictMode detaches and immediately reattaches the same shell. Only the
	// last subscriber leaving for good should retire this app's session.
	let shellReaders = 0;
	function subscribeShell(): () => void {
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
		const match = useRouterState({ select: (state) => state.matches.at(-1) });
		const data: unknown = match?.loaderData;
		const answer = useMemo(() => signedInRouteAnswerSchema.safeParse(data).data, [data]);
		const route = routes.find((entry) => entry.path === match?.routeId);
		const [lastValidNavigation, setLastValidNavigation] = useState<SignedInNavigationState | null>(
			initialState?.navigation ?? null,
		);
		const admitted =
			match?.status === 'success' && route && answer?.kind === 'signed-in-app' ? answer : null;
		// Retain only shell navigation across a refusal. Never reuse the previous route view.
		if (admitted && admitted.navigation !== lastValidNavigation)
			setLastValidNavigation(admitted.navigation);
		const navigation = admitted?.navigation ?? lastValidNavigation;
		if (!navigation || !session) return refusal();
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
				...(authOrigin === undefined ? {} : { authOrigin }),
				...(appOrigin === undefined ? {} : { appOrigin }),
				personLink: signedInPersonLink,
				onNavigate,
				...(extraNavItems.length > 0 ? { extraNavItems } : {}),
			},
			admitted && route
				? createElement(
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
					)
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
					createElement(ActiveSession, { store: session.store }, frame),
				),
			),
		);
	}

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
			shouldReload: entry.path === '/me' ? ({ cause }) => cause !== 'stay' : true,
			loader: async ({ location: destination, abortController }): Promise<SignedInRouteAnswer> => {
				if (disposed || session?.store.isActive() === false) return { kind: 'refused' };
				const first = bootstrap;
				bootstrap = undefined;
				if (first && correspondsTo(first, destination.pathname, entry.id)) return first;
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
	router.subscribe('onResolved', () => {
		if (typeof document === 'undefined') return;
		const match = router.state.matches.at(-1);
		document.title = routes.find((entry) => entry.path === match?.routeId)?.title ?? 'Switchboard';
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
		if (
			initialState.centralWebSocketOrigin !== null &&
			hasPrebootTokenForOrganization(initialState.navigation.activeOrganization.organizationId)
		)
			session.store.preconnect();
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
