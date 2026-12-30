import {
	organizationAdminPage,
	organizationAdminPagePath,
} from '#sign-in-core/better-auth/organization-admin-page';
import { organizationChoiceAllows } from '#sign-in-core/better-auth/organization-permission-check';
import {
	createSignInProvider,
	type SignInProviderProps,
} from '#sign-in-core/better-auth/provider-configuration';
import type { ProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import { verifiedSessionCookie } from '#sign-in-core/better-auth/shell-session-plugin';
import {
	personSessionPorts,
	requireStoredValue,
} from '#sign-in-core/better-auth/store-result-adapters';
import { signedInNavigationRoutes } from '#sign-in-core/contracts/sign-in-navigation';
import {
	runSignInTracedOperation,
	type SignInTracer,
} from '#sign-in-core/contracts/sign-in-tracing';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';
import type { NavigationBundle } from '#sign-in-core/storage/signed-in-navigation-read-store';

/** Cookie-bound admin document admission. Tokens remain with the existing native mint route. */
export async function respondToOrganizationAdminPage(props: {
	readonly request: Request;
	readonly state: ProviderRequestState;
	readonly configuration: Omit<SignInProviderProps, 'authority' | 'requestState'>;
	readonly tracer: SignInTracer;
}): Promise<Response> {
	const { request, state, configuration, tracer } = props;
	const machineLogin = configuration.configuration.machineLogin;
	const provider = configuration.platform.runReadBatch
		? undefined
		: createSignInProvider({
				...configuration,
				requestState: state,
				authority: { kind: 'public' },
			});
	if (request.method !== 'GET') return Response.json({ error: 'not-found' }, { status: 404 });
	const readBundle = async (): Promise<NavigationBundle | null | undefined> => {
		if (!configuration.platform.runReadBatch) return undefined;
		const token = await verifiedSessionCookie(
			request.headers,
			configuration.configuration.issuer,
			configuration.secret,
		);
		if (!token) return null;
		const result = requireStoredValue(
			await configuration.store.navigation.readNavigationBundleByToken({
				token,
				page: '/organization-admin',
			}),
		);
		return result.kind === 'live' ? result.bundle : null;
	};
	const bundle = await readBundle();
	const persons = personSessionPorts(configuration.store.persons);
	const liveSession = async (): Promise<{
		readonly personId: string;
		readonly accountEmail: string;
		readonly activeOrganizationId: string | null;
	} | null> => {
		if (bundle !== undefined) {
			if (!bundle) return null;
			const { session, user } = bundle.current;
			if (
				session.activeOrganizationId !== null &&
				!bundle.memberships.some((entry) => entry.organizationId === session.activeOrganizationId)
			)
				return null;
			return {
				personId: user.id,
				accountEmail: user.email,
				activeOrganizationId: session.activeOrganizationId,
			};
		}
		if (!provider) return null;
		const current = await provider.api.getSession({
			headers: request.headers,
			query: { disableCookieCache: true, disableRefresh: true },
		});
		if (
			current === null ||
			!current.user.emailVerified ||
			!(await persons.isPersonSessionActive(current.user.id, current.session.id))
		)
			return null;
		const activeOrganizationId =
			'activeOrganizationId' in current.session &&
			typeof current.session.activeOrganizationId === 'string'
				? current.session.activeOrganizationId
				: null;
		return {
			personId: current.user.id,
			accountEmail: current.user.email,
			activeOrganizationId,
		};
	};
	const spanAttributes = { 'url.route': organizationAdminPagePath };
	const current = await runSignInTracedOperation(liveSession, (run) =>
		tracer.withSpan('sign-in.org-admin.session', spanAttributes, run),
	);
	// Built, not `Response.redirect`: hosts add headers to every response.
	const seeOther = (pathname: string): Response =>
		new Response(null, {
			status: 303,
			headers: {
				location: new URL(pathname, configuration.configuration.issuer).toString(),
				'cache-control': 'no-store',
			},
		});
	if (current === null) return seeOther('/sign-in');
	const memberships =
		bundle?.memberships ??
		requireStoredValue(
			await runSignInTracedOperation(
				() => configuration.store.organizations.membershipsForPerson(current.personId),
				(run) => tracer.withSpan('sign-in.org-admin.memberships', spanAttributes, run),
			),
		);
	const membership = memberships.find(
		(candidate) => candidate.organizationId === current.activeOrganizationId,
	);
	if (membership === undefined) return seeOther('/owner-ready');
	const pageAccess = await runSignInTracedOperation(
		async () => {
			let showPeopleLink = false;
			try {
				showPeopleLink = !provider
					? organizationChoiceAllows(membership.role, 'organization:view')
					: (
							await provider.api.hasPermission({
								headers: request.headers,
								body: {
									organizationId: membership.organizationId,
									permissions: { organization: ['view'] },
								},
							})
						).success;
			} catch {
				// A failed read hides only the link; the People page keeps its own guard.
			}
			const choices = memberships
				.map(({ organizationId, organizationName, role }) => ({
					organizationId,
					organizationName,
					role,
				}))
				.toSorted((left, right) => left.organizationId.localeCompare(right.organizationId));
			const activeChoice = choices.find(
				(candidate) => candidate.organizationId === membership.organizationId,
			);
			if (activeChoice === undefined) return null;
			const destinations = signedInNavigationRoutes
				.filter(
					(route) =>
						route.permission === 'person' ||
						organizationChoiceAllows(membership.role, route.permission),
				)
				.map((route) => route.path);
			return {
				activeChoice,
				choices,
				showPeopleLink,
				destinations,
				showMachines:
					machineLogin !== undefined && organizationChoiceAllows(membership.role, 'machine:enroll'),
			};
		},
		(run) => tracer.withSpan('sign-in.org-admin.permission', spanAttributes, run),
	);
	if (pageAccess === null) return seeOther('/owner-ready');
	return organizationAdminPage({
		organizationId: membership.organizationId,
		organizationName: membership.organizationName,
		viewerPersonId: current.personId,
		operationId: configuration.platform.ids.nextId(),
		showPeopleLink: pageAccess.showPeopleLink,
		navigation: {
			page: '/organization-admin',
			...(membership.role === 'owner'
				? {
						hasEnrolledPasskey:
							bundle?.hasPasskey ??
							requireStoredValue(
								await configuration.store.passkeys.listForPerson(
									personIdSchema.parse(current.personId),
								),
							).length > 0,
					}
				: {}),
			activeOrganization: pageAccess.activeChoice,
			choices: pageAccess.choices,
			destinations: pageAccess.destinations,
			showOrganizationAdmin: membership.role === 'owner',
			accountEmail: current.accountEmail,
			personId: current.personId,
			...(pageAccess.showMachines ? { showMachines: true } : {}),
		},
		crypto: configuration.platform.crypto,
		centralWebSocketOrigin: configuration.configuration.centralWebSocketOrigin,
	});
}
