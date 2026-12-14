import '#sign-in-core/pages/islands/zod-without-jit';
import type {
	ExtraNavDescriptor as ShellExtraNavDescriptor,
	ExtraNavIcon,
} from '@agent-collaboration/switchboard-ui';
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
	useState,
	type MouseEvent as ReactMouseEvent,
	type ComponentType,
	type ReactElement,
} from 'react';

import {
	approvalContinuationSearch,
	approvalsDeeplinkPath,
	parseApprovalsDeeplinkPath,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import {
	isContributedPagePath,
	signedInRouteContextPath,
} from '#sign-in-core/contracts/sign-in-route-bundles';

import { SignedInAppShell, signedInPersonLink } from './live-switchboard-shell';
import {
	signedInRouteAnswerSchema,
	type SignedInAppState,
	type SignedInRouteAnswer,
} from './sign-in-island-state';

type RouteView = ComponentType<{ readonly state: SignedInAppState }>;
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
	readonly router: AnyRouter;
	readonly navItems: readonly NavItem[];
}

function lazyRoute(
	load: () => Promise<(state: SignedInAppState) => ReactElement | null>,
): RouteView {
	return lazy(async () => {
		const render = await load();
		return {
			default: ({ state }: { readonly state: SignedInAppState }): ReactElement | null =>
				render(state),
		};
	});
}

const approvals = lazyRoute(async () => (await import('./approvals-island')).renderApprovalsIsland);
const coreRoutes = [
	{
		path: '/me',
		title: 'Security',
		route: lazyRoute(async () => (await import('./me-island')).renderMeIsland),
	},
	{
		path: '/people',
		title: 'People',
		route: lazyRoute(async () => (await import('./people-island')).renderPeopleIsland),
	},
	{ path: '/approvals', title: 'Approvals', route: approvals },
	{ path: '/approvals/$requestId', title: 'Approvals', route: approvals },
	{
		path: '/organization-admin',
		title: 'Workspaces',
		route: lazyRoute(
			async () => (await import('./organization-admin-island')).renderOrganizationAdminIsland,
		),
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
}

export async function loadSignedInRoute({
	href,
	signal,
	replaceDocument,
	routeId,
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
	const signInLocation = '/sign-in' + continuation;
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
	readonly initialState?: SignedInAppState;
	readonly history?: RouterHistory;
	readonly extraRoutes?: readonly RouteContribution[];
	readonly replaceDocument?: (href: string) => void;
}

export function createSignedInApp(options: AppOptions = {}): SignedInApp {
	const {
		extraRoutes = [],
		initialState,
		history,
		replaceDocument = (href: string): void => location.replace(href),
	} = options;
	const routes: { path: string; title: string; route: RouteView; id?: string }[] = [...coreRoutes];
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

	function Shell(): ReactElement {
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
		if (!navigation) return refusal();
		const onNavigate = (href: string): void => {
			void router.navigate({ to: href });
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
		return createElement(
			SignedInAppShell,
			{
				navigation,
				personLink: signedInPersonLink,
				onNavigate,
				...(extraNavItems.length > 0 ? { extraNavItems } : {}),
			},
			admitted && route
				? createElement(
						Suspense,
						{ fallback: null },
						createElement(route.route, { state: admitted, key: match?.id }),
					)
				: refusalCard(onNavigate),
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
			shouldReload: true,
			loader: async ({ location: destination, abortController }): Promise<SignedInRouteAnswer> => {
				const first = bootstrap;
				bootstrap = undefined;
				if (first && correspondsTo(first, destination.pathname, entry.id)) return first;
				const answer = await loadSignedInRoute({
					href: destination.pathname + destination.searchStr,
					signal: abortController.signal,
					replaceDocument,
					...(entry.id === undefined ? {} : { routeId: entry.id }),
				});
				if (
					answer.kind === 'signed-in-app' &&
					initialState &&
					(answer.navigation.personId !== initialState.navigation.personId ||
						answer.navigation.activeOrganization.organizationId !==
							initialState.navigation.activeOrganization.organizationId)
				) {
					if (!abortController.signal.aborted) replaceDocument('/approvals');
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
	return { router, navItems };
}
