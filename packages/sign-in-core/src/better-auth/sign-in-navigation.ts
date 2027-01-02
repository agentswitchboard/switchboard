import type { FactorPageState } from '#sign-in-core/better-auth/factor-enrollment-page';
import { organizationChoiceAllows } from '#sign-in-core/better-auth/organization-permission-check';
import { requireStoredValue } from '#sign-in-core/better-auth/store-result-adapters';
import type { OrganizationChoice } from '#sign-in-core/contracts/organization-membership';
import { mintPageNonce } from '#sign-in-core/contracts/page-nonce';
import {
	approvalContinuationSearch,
	approvalsDeeplinkPath,
	isSignedInNavigationPath,
	parseApprovalRequestId,
	parseApprovalsDeeplinkPath,
	signedInNavigationRoutes,
	type PendingApprovalDevice,
	type SignedInNavigationPath,
} from '#sign-in-core/contracts/sign-in-navigation';
import type { SignInPlatform, Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import {
	isContributedPagePath,
	signInAssetVersionHeader,
} from '#sign-in-core/contracts/sign-in-route-bundles';
import {
	runSignInTracedOperation,
	scrubSignInSpanRoute,
	type SignInTracer,
} from '#sign-in-core/contracts/sign-in-tracing';
import {
	readPersonOrganizationContext,
	type OrganizationSessionView,
} from '#sign-in-core/organizations/person-organization-context';
import type { SignedInRouteAnswer } from '#sign-in-core/pages/islands/sign-in-island-state';
import { renderSignedInNavigationPage } from '#sign-in-core/pages/signed-in-navigation-page';
import type { FactorSessionState } from '#sign-in-core/second-factors/second-factor-session';
import {
	decideRecentSecondFactor,
	remainingApprovalStepUpMs,
} from '#sign-in-core/second-factors/second-factor-step-up';
import { listPendingDeviceCodesForApprover } from '#sign-in-core/storage/device-code-store';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import { personIdSchema, type SignInStore } from '#sign-in-core/storage/models/sign-in-store';
import type { NavigationBundle } from '#sign-in-core/storage/signed-in-navigation-read-store';
import { signInAssetsVersion } from '#sign-in-page-assets';

export interface SignedInNavigationAccount {
	readonly approvalStepUpRemainingMs?: number;
	readonly choices: readonly OrganizationChoice[];
	readonly activeOrganization: OrganizationChoice | null;
	readonly factorPage: FactorPageState;
	readonly email: string;
	readonly userId: string;
}

export async function readSignedInNavigationAccount(props: {
	readonly session: OrganizationSessionView;
	readonly store: Pick<SignInStore, 'organizations' | 'factors'>;
	readonly clock: SignInPlatform['clock'];
}): Promise<SignedInNavigationAccount | null> {
	const { session } = props;
	if (session.kind === 'unavailable') throw new Error('Session unavailable');
	if (session.kind === 'signed-out') return null;

	const [organization, factors] = await Promise.all([
		readPersonOrganizationContext({ session, store: props.store.organizations }),
		props.store.factors.readSession(
			personIdSchema.parse(session.value.user.id),
			session.value.session.id,
		),
	]);
	if (organization.kind !== 'available') throw new Error('Organization context unavailable');
	const storedFactors = requireStoredValue(factors);
	return navigationAccount(session.value, organization.choices, storedFactors, props.clock);
}
function navigationAccount(
	current: NavigationBundle['current'],
	choices: readonly OrganizationChoice[],
	storedFactors: FactorSessionState | null,
	clock: SignInPlatform['clock'],
): SignedInNavigationAccount {
	const now = clock.now();
	const factorPage =
		storedFactors === null
			? 'hidden'
			: storedFactors.enrollment.kind === 'never-enrolled'
				? 'enroll-app'
				: decideRecentSecondFactor({
							now,
							confirmation: storedFactors.confirmation,
					  }).kind === 'confirmed'
					? 'confirmed'
					: 'confirm';
	return {
		...(storedFactors === null
			? {}
			: {
					approvalStepUpRemainingMs: remainingApprovalStepUpMs({
						now,
						confirmation: storedFactors.confirmation,
					}),
				}),
		choices,
		activeOrganization:
			choices.find((choice) => choice.organizationId === current.session.activeOrganizationId) ??
			null,
		factorPage,
		email: current.user.email,
		userId: current.user.id,
	};
}

/**
 * Who the signed-in navigation state names: the account's email for the shell's account menu, and
 * the person whose browser-kept agent surface and task the page reads and clears (R7).
 */
export function signedInNavigationIdentity(
	account: Pick<SignedInNavigationAccount, 'email' | 'userId'>,
): { readonly accountEmail: string; readonly personId: string } {
	return { accountEmail: account.email, personId: account.userId };
}

export function hasPendingSignInContinuation(url: URL): boolean {
	return url.searchParams.has('authorize') || url.searchParams.has('client_id');
}

/** The link on the setup page and direct shell requests use the same facts.
 * Read-only navigation requires an enrolled account (`confirmed` or `confirm`) with an active
 * organization, never an active 15-minute step-up window. Step-up is enforced server-side, not
 * by this gate, on factor and passkey changes (`requireFactorChange`), organization people
 * changes (`requireOrganizationStepUp`), Central writes (Central's `secondFactorRequired`), and
 * linking another sign-in provider on `/me` (`POST /api/auth/link-social` initiation and
 * `link-account` callback). Only `organization/set-active` does not require step-up. */
export function signedInNavigationMembership(
	account: SignedInNavigationAccount | null,
	url: URL,
): OrganizationChoice | null {
	const enrolled =
		account !== null && (account.factorPage === 'confirmed' || account.factorPage === 'confirm');
	if (!enrolled || hasPendingSignInContinuation(url)) return null;
	return account.activeOrganization;
}

/** A sign-in or factor request's D118 `approval=` continuation, read before any session or effect. */
export type ApprovalContinuation =
	| { readonly kind: 'absent' }
	| { readonly kind: 'approval'; readonly requestId: Uuid7 }
	| { readonly kind: 'refused' };

/**
 * Exactly one canonical UUIDv7 `approval`, never beside a `/device` continuation (`device` or
 * `returnTo`), a native CLI `authorize`, or a flat `client_id`, on the sign-in pages and the factor
 * routes alike.
 */
export function readApprovalContinuation(url: URL): ApprovalContinuation {
	const approvals = url.searchParams.getAll('approval');
	const first = approvals[0];
	if (first === undefined) return { kind: 'absent' };
	const requestId = parseApprovalRequestId(first);
	if (
		requestId === null ||
		approvals.length !== 1 ||
		url.searchParams.has('device') ||
		url.searchParams.has('returnTo') ||
		url.searchParams.has('authorize') ||
		url.searchParams.has('client_id')
	)
		return { kind: 'refused' };
	return { kind: 'approval', requestId };
}

/**
 * Where a signed-in account carrying an `approval=` continuation goes next (D118): straight to the
 * focused approval once it may use signed-in navigation, otherwise to setup with the continuation
 * kept. `/sign-in` follows it; `/owner-ready` follows it only when it leads to the approval.
 */
export function approvalContinuationLandingPath(
	account: SignedInNavigationAccount | null,
	url: URL,
	requestId: Uuid7,
): { readonly kind: 'approval' | 'setup'; readonly location: string } {
	return signedInNavigationMembership(account, url) === null
		? { kind: 'setup', location: `/owner-ready${approvalContinuationSearch(requestId)}` }
		: { kind: 'approval', location: approvalsDeeplinkPath(requestId) };
}

/** Which signed-in navigation page a request path serves, and the approval it focuses (D118). */
export type SignedInNavigationTarget =
	| { readonly kind: 'page'; readonly page: SignedInNavigationPath }
	| {
			readonly kind: 'focusedApproval';
			readonly page: '/approvals';
			readonly focusedApprovalId: Uuid7;
	  };

/**
 * `/approvals`, `/me` and `/people` serve themselves; `/approvals/<requestId>` serves `/approvals`
 * focused on that request. Every other path, including a refused `/approvals/...` segment, is not a
 * signed-in navigation page.
 */
export function resolveSignedInNavigationTarget(pathname: string): SignedInNavigationTarget | null {
	const deeplink = parseApprovalsDeeplinkPath(pathname);
	if (deeplink.kind === 'deeplink')
		return { kind: 'focusedApproval', page: '/approvals', focusedApprovalId: deeplink.requestId };
	return isSignedInNavigationPath(pathname) ? { kind: 'page', page: pathname } : null;
}

type PasskeyListingPersonId = Parameters<SignInStore['passkeys']['listForPerson']>[0];

/**
 * Whether the signed-in person has a passkey enrolled, read for `/approvals` alone: its island arms
 * a session decision for a passkey only then, and a person with only an authenticator app goes
 * straight to the app code. Every other page answers `undefined` without reading passkeys.
 */
export async function readApprovalsPasskeyEnrollment(props: {
	readonly page: SignedInNavigationPath;
	readonly userId: string;
	readonly listPasskeys: (
		personId: PasskeyListingPersonId,
	) => Promise<SignInStoreResult<readonly unknown[]>>;
}): Promise<boolean | undefined> {
	if (props.page !== '/approvals') return undefined;
	const passkeys = requireStoredValue(await props.listPasskeys(personIdSchema.parse(props.userId)));
	return passkeys.length > 0;
}

export interface ServerRouteAdmissionDescriptor {
	readonly id: string;
	readonly pathMatcher: (pathname: string) => boolean;
	readonly title: string;
	readonly admit: (context: {
		readonly account: SignedInNavigationAccount;
		readonly membership: OrganizationChoice;
		readonly pathname: string;
	}) => boolean | Promise<boolean>;
	readonly embeddedAssetKey?: string;
	readonly bootstrapAndCsp: {
		readonly assets: ReadonlyMap<string, string>;
		readonly navigationPage: '/me';
	};
}

export function collectContributedScripts(
	extraRoutes: readonly ServerRouteAdmissionDescriptor[],
): ReadonlyMap<string, string> {
	const assets = new Map<string, string>();
	const routeIds = new Set<string>();
	for (const route of extraRoutes) {
		if (!route.id || routeIds.has(route.id))
			throw new Error('Duplicate or empty signed-in route ID');
		routeIds.add(route.id);
		for (const [path, source] of route.bootstrapAndCsp.assets) {
			if (
				!/^\/assets\/[\w.-]+-[a-f0-9]{16}\.js$/u.test(path) ||
				(assets.has(path) && assets.get(path) !== source)
			)
				throw new Error('Invalid signed-in asset path');
			assets.set(path, source);
		}
		if (
			route.embeddedAssetKey !== undefined &&
			!route.bootstrapAndCsp.assets.has(route.embeddedAssetKey)
		)
			throw new Error('Missing signed-in route entry');
	}

	return assets;
}

/** The nested URL is input data, never a redirect target or another public endpoint. */
export function routeContextDestination(url: URL): URL | null {
	const routes = url.searchParams.getAll('route');
	const route = routes[0];
	if (
		routes.length !== 1 ||
		route === undefined ||
		!route.startsWith('/') ||
		route.startsWith('//') ||
		/[\\#\p{Cc}]/u.test(route)
	)
		return null;
	const destination = new URL(route, url.origin);
	if (destination.origin !== url.origin || destination.pathname !== route.split('?')[0])
		return null;
	return destination;
}

/** Distribution routes cannot replace a core document, API, callback or asset. */
export function matchContributedPage(
	routes: readonly ServerRouteAdmissionDescriptor[],
	destination: URL,
): ServerRouteAdmissionDescriptor | undefined {
	const { pathname } = destination;
	if (routes.length === 0 || !isContributedPagePath(pathname)) return undefined;
	const matches = routes.filter((route) => route.pathMatcher(pathname));
	if (matches.length > 1) throw new Error('Ambiguous route contribution');
	return matches[0];
}

export function routeAnswer(answer: SignedInRouteAnswer, status: 200 | 401 | 403 | 404): Response {
	return Response.json(answer, {
		status,
		headers: { [signInAssetVersionHeader]: signInAssetsVersion, 'cache-control': 'no-store' },
	});
}

function redirectToSignInStep(location: string): Response {
	return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
}

export async function respondToSignedInNavigation(props: {
	readonly page: SignedInNavigationPath | '/organization-admin';
	/** The `/approvals/<requestId>` deeplink's request; only with `page: '/approvals'` (D118). */
	readonly focusedApprovalId?: Uuid7;
	readonly url: URL;
	readonly headers: Headers;
	readonly readBundle?: () => Promise<NavigationBundle | null>;
	readonly readAccount: () => Promise<SignedInNavigationAccount | null>;
	readonly contextOnly: boolean;
	readonly tracer?: SignInTracer;
	readonly contribution?: ServerRouteAdmissionDescriptor;
	readonly store: SignInStore;
	readonly platform: SignInPlatform;
	readonly machineLoginEnabled?: boolean;
	readonly routerClientId?: string;
	readonly openDatabase?: SignInDatabaseFactory;
	readonly centralWebSocketOrigin?: string;
	readonly appOrigin?: string;
}): Promise<Response> {
	if (props.focusedApprovalId !== undefined && props.page !== '/approvals')
		throw new Error('A focused approval belongs only to /approvals');
	if (props.headers.has('authorization')) return routeAnswer({ kind: 'refused' }, 403);
	const { tracer, openDatabase, routerClientId } = props;
	function trace<TResult>(
		phase: 'account' | 'pending-devices' | 'render',
		run: () => Promise<TResult>,
	): Promise<TResult> {
		return tracer === undefined
			? run()
			: runSignInTracedOperation(run, (runOnce) =>
					tracer.withSpan(
						'sign-in.signed-in-nav.' + phase,
						{ 'url.route': scrubSignInSpanRoute(props.url.pathname) },
						runOnce,
					),
				);
	}
	const bundle = props.readBundle ? await trace('account', props.readBundle) : undefined;
	const account =
		bundle === undefined
			? await trace('account', props.readAccount)
			: bundle === null
				? null
				: navigationAccount(
						bundle.current,
						bundle.memberships
							.map(({ organizationId, organizationName, role }) => ({
								organizationId,
								organizationName,
								role,
							}))
							.toSorted((left, right) => left.organizationId.localeCompare(right.organizationId)),
						bundle.factors,
						props.platform.clock,
					);
	// A deeplink keeps its request through sign-in and setup as the `approval=` continuation,
	// as a machine login keeps its `device=` code; the deeplink's own query is not carried.
	const approvalContinuation =
		props.focusedApprovalId === undefined
			? ''
			: approvalContinuationSearch(props.focusedApprovalId);
	if (account === null) {
		const signInLocation = `/sign-in${approvalContinuation}`;
		return props.contextOnly
			? routeAnswer({ kind: 'signed-out', signInLocation }, 401)
			: redirectToSignInStep(signInLocation);
	}
	const activeOrganization = signedInNavigationMembership(account, props.url);
	if (activeOrganization === null) {
		const location = `/owner-ready${props.focusedApprovalId === undefined ? props.url.search : approvalContinuation}`;
		return props.contextOnly
			? routeAnswer({ kind: 'redirect', location }, 403)
			: redirectToSignInStep(location);
	}
	const contribution = props.contribution;
	if (
		contribution !== undefined &&
		!(await contribution.admit({
			account,
			membership: activeOrganization,
			pathname: props.url.pathname,
		}))
	)
		return routeAnswer({ kind: 'refused' }, 403);
	const destinations = signedInNavigationRoutes
		.filter(
			(route) =>
				route.permission === 'person' ||
				organizationChoiceAllows(activeOrganization.role, route.permission),
		)
		.map((route) => route.path);
	if (props.page !== '/organization-admin' && !destinations.includes(props.page))
		return routeAnswer({ kind: 'refused' }, 403);

	const canEnrollMachines =
		props.machineLoginEnabled === true &&
		organizationChoiceAllows(activeOrganization.role, 'machine:enroll');
	let pendingDevices: readonly PendingApprovalDevice[] | undefined;
	if (
		props.page === '/approvals' &&
		canEnrollMachines &&
		openDatabase !== undefined &&
		routerClientId !== undefined
	) {
		pendingDevices =
			bundle?.pendingDevices ??
			(await trace('pending-devices', () =>
				listPendingDeviceCodesForApprover({
					openDatabase,
					organizationId: activeOrganization.organizationId,
					approver: account.userId,
					routerClientId,
					now: props.platform.clock.now(),
				}),
			));
	}

	const hasEnrolledPasskey = bundle
		? props.page === '/approvals' ||
			((props.page === '/organization-admin' || (props.page === '/me' && !contribution)) &&
				activeOrganization.role === 'owner')
			? bundle.hasPasskey
			: undefined
		: props.page === '/organization-admin' || (props.page === '/me' && contribution === undefined)
			? activeOrganization.role === 'owner'
				? requireStoredValue(
						await props.store.passkeys.listForPerson(personIdSchema.parse(account.userId)),
					).length > 0
				: undefined
			: await readApprovalsPasskeyEnrollment({
					page: props.page,
					userId: account.userId,
					listPasskeys: (personId) => props.store.passkeys.listForPerson(personId),
				});

	const navigation = {
		...(props.page === '/approvals' && account.approvalStepUpRemainingMs !== undefined
			? { approvalStepUpRemainingMs: account.approvalStepUpRemainingMs }
			: {}),
		page: props.page,
		activeOrganization,
		choices: account.choices,
		destinations,
		showOrganizationAdmin: activeOrganization.role === 'owner',
		...signedInNavigationIdentity(account),
		...(canEnrollMachines ? { showMachines: true } : {}),
		...(pendingDevices === undefined ? {} : { pendingDevices }),
		...(props.focusedApprovalId === undefined
			? {}
			: { focusedApprovalId: props.focusedApprovalId }),
		...(hasEnrolledPasskey === undefined ? {} : { hasEnrolledPasskey }),
	};
	return trace('render', async () => {
		const centralWebSocketOrigin = props.centralWebSocketOrigin;
		if (props.contextOnly) {
			const initialRouteContext =
				props.page === '/organization-admin'
					? ({
							kind: 'organization-admin',
							operationId: props.platform.ids.nextId(),
							viewerPersonId: account.userId,
						} as const)
					: contribution === undefined
						? undefined
						: ({ kind: 'contribution', id: contribution.id } as const);
			return routeAnswer(
				{
					kind: 'signed-in-app',
					navigation,
					centralWebSocketOrigin: centralWebSocketOrigin ?? null,
					...(props.appOrigin === undefined ? {} : { appOrigin: props.appOrigin }),
					...(initialRouteContext === undefined ? {} : { initialRouteContext }),
				},
				200,
			);
		}
		return renderSignedInNavigationPage({
			nonce: mintPageNonce(props.platform.crypto),
			state: navigation,
			...(props.appOrigin === undefined ? {} : { appOrigin: props.appOrigin }),
			...(centralWebSocketOrigin === undefined ? {} : { centralWebSocketOrigin }),
			...(contribution === undefined
				? {}
				: {
						contribution: {
							id: contribution.id,
							title: contribution.title,
							...(contribution.embeddedAssetKey === undefined
								? {}
								: { entryPath: contribution.embeddedAssetKey }),
						},
					}),
		});
	});
}
