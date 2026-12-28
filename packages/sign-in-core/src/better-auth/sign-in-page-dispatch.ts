import {
	readFirstPartyWebAuthorization,
	webAuthorizationFactorSatisfied,
} from '#sign-in-core/better-auth/first-party-web-authorization';
import {
	minimalOwnerPage,
	ownerAuthorizationContinuation,
} from '#sign-in-core/better-auth/minimal-owner-pages';
import { organizationChoiceAllows } from '#sign-in-core/better-auth/organization-permission-check';
import { createSignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import { type ProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import type { SignInHttpConfiguration } from '#sign-in-core/better-auth/sign-in-http-handler';
import {
	approvalContinuationLandingPath,
	type readSignedInNavigationAccount,
	signedInNavigationMembership,
} from '#sign-in-core/better-auth/sign-in-navigation';
import { requireStoredValue } from '#sign-in-core/better-auth/store-result-adapters';
import {
	deviceContinuationLandingPath,
	deviceContinuationOwnerReadyLocation,
	deviceContinuationPageProps,
	type DeviceContinuation,
} from '#sign-in-core/contracts/device-continuation';
import { organizationPeoplePermission } from '#sign-in-core/contracts/sign-in-navigation';
import { uuid7Schema, type Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import type { OrganizationFleetState } from '#sign-in-core/organizations/organization-provisioning';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';
interface PageRequest {
	readonly request: Request;
	readonly state: ProviderRequestState;
	readonly configuration: SignInHttpConfiguration;
	readonly readCurrentAccount: () => ReturnType<typeof readSignedInNavigationAccount>;
}
export async function respondToOwnerPage(
	input: PageRequest & {
		readonly approvalRequestId: Uuid7 | null;
		readonly deviceContinuation: Exclude<DeviceContinuation, { readonly kind: 'refused' }>;
	},
): Promise<Response> {
	const {
		request,
		state,
		configuration,
		readCurrentAccount,
		approvalRequestId,
		deviceContinuation,
	} = input;
	const machineLogin = configuration.configuration.machineLogin;
	const url = new URL(request.url);

	// Validated before any session read, so a refused continuation has no effect.
	const pageContinuation = ownerAuthorizationContinuation(url, configuration.configuration, 'page');
	if (pageContinuation.kind === 'refused') return invalidRequestResponse();
	if (
		url.pathname === '/sign-in' &&
		pageContinuation.kind === 'absent' &&
		!url.searchParams.has('error')
	) {
		const existingAccount = await readCurrentAccount();
		if (existingAccount !== null && deviceContinuation.kind !== 'absent')
			return seeOtherPath(
				existingAccount.activeOrganization === null
					? deviceContinuationOwnerReadyLocation(deviceContinuation)
					: deviceContinuationLandingPath(deviceContinuation),
			);
		if (existingAccount !== null)
			return seeOtherPath(
				approvalRequestId === null
					? signedInLandingPath(existingAccount)
					: approvalContinuationLandingPath(existingAccount, url, approvalRequestId).location,
			);
	}

	let organizationSetup:
		| { readonly organizationId: string; readonly state: OrganizationFleetState }
		| undefined;
	let account = url.pathname === '/owner-ready' ? await readCurrentAccount() : null;
	let passkeyOnlyStepUp = false;
	let webContinuationReady: string | null = null;
	if (
		account !== null &&
		pageContinuation.kind === 'resume' &&
		pageContinuation.profile === 'web' &&
		account.factorPage !== 'enroll-app'
	) {
		const web = readFirstPartyWebAuthorization(
			pageContinuation.authorization,
			configuration.configuration,
		);
		passkeyOnlyStepUp =
			web.kind === 'web' && web.query.acr_values === 'urn:switchboard:2fa:passkey';
		const current = await createSignInProvider({
			...configuration,
			requestState: state,
			authority: { kind: 'public' },
		}).api.getSession({
			headers: request.headers,
			query: { disableCookieCache: true, disableRefresh: true },
		});
		if (current === null) return seeOtherPath(`/sign-in${url.search}`);
		const factors = requireStoredValue(
			await configuration.store.factors.readSession(
				personIdSchema.parse(current.user.id),
				uuid7Schema.parse(current.session.id),
			),
		);
		if (
			web.kind !== 'web' ||
			factors === null ||
			!webAuthorizationFactorSatisfied({
				query: web.query,
				confirmation: factors.confirmation,
				now: configuration.platform.clock.now(),
			})
		)
			account = { ...account, factorPage: 'confirm' };
		else webContinuationReady = web.authorization;
	}
	if (url.pathname === '/owner-ready' && account === null)
		return seeOtherPath(`/sign-in${url.search}`);
	const memberships = account?.choices ?? [];
	const activeOrganizationId = account?.activeOrganization?.organizationId ?? null;
	// `/device` sends an account here only while no organization is active, so this cannot loop.
	if (deviceContinuation.kind !== 'absent' && activeOrganizationId !== null)
		return seeOtherPath(deviceContinuationLandingPath(deviceContinuation));
	if (approvalRequestId !== null && account !== null) {
		const approvalLanding = approvalContinuationLandingPath(account, url, approvalRequestId);
		if (approvalLanding.kind === 'approval') return seeOtherPath(approvalLanding.location);
	}
	const selectionRequired = memberships.length > 0 && activeOrganizationId === null;
	if (account?.activeOrganization?.role === 'owner') {
		const organizationId = account.activeOrganization.organizationId;
		const fleetState = requireStoredValue(
			await configuration.store.organizations.readFleetState(organizationId),
		);
		if (fleetState !== null) organizationSetup = { organizationId, state: fleetState };
	}
	const createOrganization =
		account?.email.toLowerCase() === configuration.configuration.ownerEmail.toLowerCase() &&
		memberships.length === 0;
	if (
		webContinuationReady !== null &&
		account?.activeOrganization !== null &&
		account?.activeOrganization !== undefined &&
		(organizationSetup === undefined || organizationSetup.state === 'ready')
	)
		return seeOtherPath(webContinuationReady);
	const navigationMembership = signedInNavigationMembership(account, url);
	// Only a confirmation reads passkeys: it offers one only to a person who has one enrolled,
	// and a passkey-only request explains how to enroll if the person has none.
	const hasEnrolledPasskey =
		account?.factorPage === 'confirm'
			? requireStoredValue(
					await configuration.store.passkeys.listForPerson(personIdSchema.parse(account.userId)),
				).length > 0
			: undefined;
	return minimalOwnerPage({
		crypto: configuration.platform.crypto,
		memberships,
		activeOrganizationId,
		selectionRequired,
		...(organizationSetup === undefined ? {} : { organizationSetup }),
		passkeyOnlyStepUp,
		factorPage: account?.factorPage ?? 'hidden',
		...(hasEnrolledPasskey === undefined ? {} : { hasEnrolledPasskey }),
		showNavigationLink: navigationMembership !== null,
		showOrganizationAdmin: navigationMembership?.role === 'owner',
		showPeopleLink:
			navigationMembership !== null &&
			organizationChoiceAllows(navigationMembership.role, organizationPeoplePermission),
		showMachinesLink:
			navigationMembership !== null &&
			machineLogin !== undefined &&
			organizationChoiceAllows(navigationMembership.role, 'machine:enroll'),
		noOrganization: account !== null && memberships.length === 0 && !createOrganization,
		createOrganization,
		ready: url.pathname === '/owner-ready',
		configuration: configuration.configuration,
		...deviceContinuationPageProps(deviceContinuation),
		...(approvalRequestId === null ? {} : { approvalRequestId }),
		resume: pageContinuation.kind === 'resume' ? pageContinuation.authorization : null,
		resumeProfile: pageContinuation.kind === 'resume' ? pageContinuation.profile : undefined,
	});
}
export function signedInLandingPath(
	account: NonNullable<Awaited<ReturnType<typeof readSignedInNavigationAccount>>>,
): '/owner-ready' | '/approvals' {
	const enrolled = account.factorPage === 'confirmed' || account.factorPage === 'confirm';
	if (account.activeOrganization === null || !enrolled) return '/owner-ready';
	return '/approvals';
}
/** The handler's generic client-input refusal, before any effect: 400 `invalid-request`, no store, no cookie. */
export function invalidRequestResponse(): Response {
	return Response.json(
		{ error: 'invalid-request' },
		{ status: 400, headers: { 'cache-control': 'no-store' } },
	);
}

export function seeOtherPath(location: string): Response {
	return new Response(null, {
		status: 303,
		headers: { location, 'cache-control': 'no-store' },
	});
}
