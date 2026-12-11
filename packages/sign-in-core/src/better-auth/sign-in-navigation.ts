import type { FactorPageState } from '#sign-in-core/better-auth/factor-enrollment-page';
import { organizationChoiceAllows } from '#sign-in-core/better-auth/organization-permission-check';
import type { SignInProvider } from '#sign-in-core/better-auth/provider-configuration';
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
	readPersonOrganizationContext,
	type OrganizationSessionView,
} from '#sign-in-core/organizations/person-organization-context';
import { renderSignedInNavigationPage } from '#sign-in-core/pages/signed-in-navigation-page';
import { decideRecentSecondFactor } from '#sign-in-core/second-factors/second-factor-step-up';
import { listPendingDeviceCodesForApprover } from '#sign-in-core/storage/device-code-store';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import { personIdSchema, type SignInStore } from '#sign-in-core/storage/models/sign-in-store';

export interface SignedInNavigationAccount {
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
	const factorPage =
		storedFactors === null
			? 'hidden'
			: storedFactors.enrollment.kind === 'never-enrolled'
				? 'enroll-app'
				: decideRecentSecondFactor({
							now: props.clock.now(),
							confirmation: storedFactors.confirmation,
					  }).kind === 'confirmed'
					? 'confirmed'
					: 'confirm';
	return {
		choices: organization.choices,
		activeOrganization:
			organization.choices.find(
				(choice) => choice.organizationId === organization.activeOrganizationId,
			) ?? null,
		factorPage,
		email: session.value.user.email,
		userId: session.value.user.id,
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
 * Exactly one canonical UUIDv7 `approval`, never beside a machine login's `device`, a native CLI
 * `authorize`, or a flat `client_id`, on the sign-in pages and the factor routes alike.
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

/**
 * The central origin a signed-in page's CSP may name (C3): only `/approvals` (its
 * `/approvals/<requestId>` deeplink is served as `/approvals`), whose island lists and decides
 * central's approvals over the person link. `/me`, `/people` and the rest connect only
 * to sign-in itself.
 */
export function signedInNavigationCentralOrigin(
	page: SignedInNavigationPath,
	centralWebSocketOrigin: string | undefined,
): string | undefined {
	return page === '/approvals' ? centralWebSocketOrigin : undefined;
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

function redirectToSignInStep(location: string): Response {
	return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
}

export async function respondToSignedInNavigation(props: {
	readonly page: SignedInNavigationPath;
	/** The `/approvals/<requestId>` deeplink's request; only with `page: '/approvals'` (D118). */
	readonly focusedApprovalId?: Uuid7;
	readonly url: URL;
	readonly headers: Headers;
	readonly provider: SignInProvider;
	readonly store: SignInStore;
	readonly platform: SignInPlatform;
	readonly machineLoginEnabled?: boolean;
	readonly routerClientId?: string;
	readonly openDatabase?: SignInDatabaseFactory;
	/** Central's person-link origin; named in the CSP of `/approvals` alone. */
	readonly centralWebSocketOrigin?: string;
}): Promise<Response> {
	if (props.focusedApprovalId !== undefined && props.page !== '/approvals')
		throw new Error('A focused approval belongs only to /approvals');
	if (props.headers.has('authorization'))
		return Response.json(
			{ kind: 'refused' },
			{ status: 403, headers: { 'cache-control': 'no-store' } },
		);
	const account = await readSignedInNavigationAccount({
		session: await props.provider.api.readShellSession({ headers: props.headers }),
		store: props.store,
		clock: props.platform.clock,
	});
	// A deeplink keeps its request through sign-in and setup as the `approval=` continuation,
	// as a machine login keeps its `device=` code; the deeplink's own query is not carried.
	const approvalContinuation =
		props.focusedApprovalId === undefined
			? ''
			: approvalContinuationSearch(props.focusedApprovalId);
	if (account === null) return redirectToSignInStep(`/sign-in${approvalContinuation}`);
	const activeOrganization = signedInNavigationMembership(account, props.url);
	if (activeOrganization === null)
		return redirectToSignInStep(
			`/owner-ready${props.focusedApprovalId === undefined ? props.url.search : approvalContinuation}`,
		);

	const destinations = signedInNavigationRoutes
		.filter(
			(route) =>
				route.permission === 'person' ||
				organizationChoiceAllows(activeOrganization.role, route.permission),
		)
		.map((route) => route.path);
	if (!destinations.includes(props.page))
		return Response.json(
			{ kind: 'refused' },
			{ status: 403, headers: { 'cache-control': 'no-store' } },
		);

	const canEnrollMachines =
		props.machineLoginEnabled === true &&
		organizationChoiceAllows(activeOrganization.role, 'machine:enroll');
	let pendingDevices: readonly PendingApprovalDevice[] | undefined;
	if (
		props.page === '/approvals' &&
		canEnrollMachines &&
		props.openDatabase !== undefined &&
		props.routerClientId !== undefined
	) {
		pendingDevices = await listPendingDeviceCodesForApprover({
			openDatabase: props.openDatabase,
			organizationId: activeOrganization.organizationId,
			approver: account.userId,
			routerClientId: props.routerClientId,
			now: props.platform.clock.now(),
		});
	}

	const hasEnrolledPasskey = await readApprovalsPasskeyEnrollment({
		page: props.page,
		userId: account.userId,
		listPasskeys: (personId) => props.store.passkeys.listForPerson(personId),
	});

	const centralWebSocketOrigin = signedInNavigationCentralOrigin(
		props.page,
		props.centralWebSocketOrigin,
	);
	return renderSignedInNavigationPage({
		nonce: mintPageNonce(props.platform.crypto),
		...(centralWebSocketOrigin === undefined ? {} : { centralWebSocketOrigin }),
		state: {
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
		},
	});
}
