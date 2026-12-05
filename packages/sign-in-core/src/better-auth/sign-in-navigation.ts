import type { FactorPageState } from '#sign-in-core/better-auth/factor-enrollment-page';
import { organizationChoiceAllows } from '#sign-in-core/better-auth/organization-permission-check';
import type { SignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import { requireStoredValue } from '#sign-in-core/better-auth/store-result-adapters';
import type { OrganizationChoice } from '#sign-in-core/contracts/organization-membership';
import { mintPageNonce } from '#sign-in-core/contracts/page-nonce';
import {
	signedInNavigationRoutes,
	type PendingApprovalDevice,
	type SignedInNavigationPath,
} from '#sign-in-core/contracts/sign-in-navigation';
import type { SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import {
	readPersonOrganizationContext,
	type OrganizationSessionView,
} from '#sign-in-core/organizations/person-organization-context';
import { renderSignedInNavigationPage } from '#sign-in-core/pages/signed-in-navigation-page';
import { decideRecentSecondFactor } from '#sign-in-core/second-factors/second-factor-step-up';
import { listPendingDeviceCodesForApprover } from '#sign-in-core/storage/device-code-store';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import { personIdSchema, type SignInStore } from '#sign-in-core/storage/models/sign-in-store';

interface SignedInNavigationAccount {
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

/**
 * The central origin a signed-in page's CSP may name (C3): only `/approvals`, whose island lists
 * and decides central's approvals over the person link. `/me`, `/people` and the rest connect only
 * to sign-in itself.
 */
export function signedInNavigationCentralOrigin(
	page: SignedInNavigationPath,
	centralWebSocketOrigin: string | undefined,
): string | undefined {
	return page === '/approvals' ? centralWebSocketOrigin : undefined;
}

function redirectToSignInStep(location: string): Response {
	return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
}

export async function respondToSignedInNavigation(props: {
	readonly page: SignedInNavigationPath;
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
	if (account === null) return redirectToSignInStep('/sign-in');
	const activeOrganization = signedInNavigationMembership(account, props.url);
	if (activeOrganization === null) return redirectToSignInStep(`/owner-ready${props.url.search}`);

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
			accountEmail: account.email,
			...(canEnrollMachines ? { showMachines: true } : {}),
			...(pendingDevices === undefined ? {} : { pendingDevices }),
		},
	});
}
