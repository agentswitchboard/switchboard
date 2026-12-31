import { decodeBasicCredentials } from '@better-auth/core/oauth2';
import { decodeJwt, decodeProtectedHeader } from 'jose';

import {
	webAuthorizationFactorSatisfied,
	recheckFirstPartyWebGrant,
	type FirstPartyWebAuthorization,
} from '#sign-in-core/better-auth/first-party-web-authorization';
import { fleetPermissionsForRole } from '#sign-in-core/better-auth/fleet-permission-policy';
import { releaseMachineTokenResponse } from '#sign-in-core/better-auth/machine-token-release';
import type { SignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import {
	recordCommittedFences,
	type ProviderRequestState,
} from '#sign-in-core/better-auth/provider-request-state';
import type { SignInHttpConfiguration } from '#sign-in-core/better-auth/sign-in-http-handler';
import { seeOtherPath } from '#sign-in-core/better-auth/sign-in-page-dispatch';
import {
	agentRegistrationPorts,
	personSessionPorts,
	workspaceResourcePorts,
	requireStoredValue,
} from '#sign-in-core/better-auth/store-result-adapters';
import type { PersonTokenHeader_Deserialize } from '#sign-in-core/central-link/generated/central-sign-in.gen';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { fleetPermissionPolicyDigest } from '#sign-in-core/organizations/fleet-permission-policy-digest';
import {
	decidePersonFleetIssuance,
	personFleetRefusalCause,
} from '#sign-in-core/organizations/person-fleet-issuance';
import { handleSignInRequest } from '#sign-in-core/response-release/sign-in-request-handler';
import {
	accessTokenReleaseClaimsSchema,
	type SignInResponseReleasePorts,
} from '#sign-in-core/response-release/sign-in-response-release';
import { decideRecentSecondFactor } from '#sign-in-core/second-factors/second-factor-step-up';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

interface ProviderRequest {
	readonly configuration: SignInHttpConfiguration;
	readonly state: ProviderRequestState;
	readonly request: Request;
}
export async function releaseProviderRequest(
	input: ProviderRequest & {
		readonly body: URLSearchParams | undefined;
		readonly machineToken: boolean;
		readonly webAuthorization: FirstPartyWebAuthorization;
		readonly provider: SignInProvider;
	},
): Promise<Response> {
	const { configuration, request, state, body, machineToken, webAuthorization, provider } = input;
	const url = new URL(request.url);
	const persons = personSessionPorts(configuration.store.persons);
	const machineLogin = configuration.configuration.machineLogin;
	let delegatedRequest = request;
	if (webAuthorization.kind === 'web') {
		const current = await provider.api.getSession({
			headers: request.headers,
			query: { disableCookieCache: true, disableRefresh: true },
		});
		const continuation = `?authorize=${encodeURIComponent(webAuthorization.authorization)}`;
		if (current === null || !current.user.emailVerified)
			return seeOtherPath('/sign-in' + continuation);
		const factors = requireStoredValue(
			await configuration.store.factors.readSession(
				personIdSchema.parse(current.user.id),
				uuid7Schema.parse(current.session.id),
			),
		);
		if (
			factors === null ||
			!webAuthorizationFactorSatisfied({
				query: webAuthorization.query,
				confirmation: factors.confirmation,
				now: configuration.platform.clock.now(),
			})
		)
			return seeOtherPath('/owner-ready' + continuation);
		const nativeUrl = new URL(webAuthorization.authorization);
		nativeUrl.searchParams.delete('max_age');
		nativeUrl.searchParams.delete('min_auth_time');
		delegatedRequest =
			request.method === 'POST'
				? new Request(url, {
						method: 'POST',
						headers: request.headers,
						body: nativeUrl.searchParams.toString(),
					})
				: new Request(nativeUrl, { method: 'GET', headers: request.headers });
	}
	const agents = agentRegistrationPorts(configuration.store);
	const ports: SignInResponseReleasePorts = {
		issuer: configuration.configuration.issuer,
		toolPortalOrigin: configuration.configuration.toolPortalOrigin,
		requestedResource: body?.getAll('resource').length === 1 ? body.get('resource') : null,
		managementAudience: configuration.configuration.managementAudience,
		centralAdminAudience: configuration.configuration.centralAdminAudience,
		...(configuration.configuration.firstPartyWebClients === undefined
			? {}
			: { firstPartyWebClients: configuration.configuration.firstPartyWebClients }),
		recheckWebSessionGrant: (claims) =>
			recheckFirstPartyWebGrant({
				claims,
				grant: state.webSessionGrant,
				store: configuration.store,
				clock: configuration.platform.clock,
			}),
		ownerFleetCliClientId: configuration.configuration.ownerFleetCliClientId,
		accessTokenSeconds: configuration.configuration.accessTokenSeconds,
		now: configuration.platform.clock.now,
		inspectSignedToken: (token) => {
			const { typ } = decodeProtectedHeader(token) satisfies Pick<
				PersonTokenHeader_Deserialize,
				'typ'
			>;
			if (typ !== 'at+jwt') throw new Error('Wrong signed access token type');
			return accessTokenReleaseClaimsSchema.parse(decodeJwt(token));
		},
		readAgent: agents.read,
		readWorkspaceResource: workspaceResourcePorts(configuration.store).read,
		isPersonSessionActive: persons.isPersonSessionActive,
		isPersonOrganizationSessionActive: async (personId, sessionId, organizationId) =>
			requireStoredValue(
				await configuration.store.persons.isPersonOrganizationSessionActive(
					personId,
					sessionId,
					organizationId,
				),
			),
		// The decision that signed the token, taken again on what the store holds now.
		checkPersonFleetReleaseAuthority: async (personId, sid, organizationId) => {
			const snapshotAt = configuration.platform.clock.now();
			const current = await configuration.store.authorizations.readCliOrSessionPersonFleetSnapshot(
				personId,
				sid,
				organizationId,
			);
			if (current.kind === 'store-unavailable') return 'unavailable';
			const issuance = decidePersonFleetIssuance({
				snapshot: current.value,
				snapshotAt,
				tokenLifetimeMilliseconds: configuration.configuration.accessTokenSeconds * 1000,
				loadedPolicyDigest: fleetPermissionPolicyDigest,
				permissionsForRole: fleetPermissionsForRole,
			});
			if (issuance.kind === 'issue') return 'active';
			return personFleetRefusalCause(issuance.reason) === 'authority-ended'
				? 'inactive'
				: 'unavailable';
		},
		deleteSession: async (sessionId) => {
			recordCommittedFences(state, await persons.deleteSession(sessionId));
		},
		cleanupUnboundPerson: async (personId) => {
			recordCommittedFences(state, await persons.cleanupUnboundPerson(personId));
		},
	};
	return handleSignInRequest({
		request,
		machineLoginEnabled: machineLogin !== undefined,
		providerHandler: () => provider.handler(delegatedRequest),
		issuedSessions: state.issuedSessions,
		createdUserIds: state.createdUserIds,
		ports,
		...(machineToken && machineLogin !== undefined
			? {
					releaseMachineToken: (response: Response): Promise<Response> =>
						releaseMachineTokenResponse({
							response,
							issuer: configuration.configuration.issuer,
							configuration: machineLogin,
							state: state.machineToken,
							now: configuration.platform.clock.now,
						}),
				}
			: {}),
	});
}
export async function recordSocialLoginOutcome(
	input: ProviderRequest & { readonly response: Response },
): Promise<void> {
	const { configuration, state, request, response } = input;
	const url = new URL(request.url);
	const method = /\/callback\/(google|github)$/u.exec(url.pathname)?.[1];
	if (state.loginLink.kind === 'changed') {
		const { change, accountId } = state.loginLink;
		requireStoredValue(await configuration.store.linkedLogins.record(change, 'outcome'));
		const recorded = requireStoredValue(
			await configuration.store.linkedLogins.read(change.requestId),
		);
		const account = requireStoredValue(
			await configuration.store.linkedLogins.readAccount(accountId),
		);
		if (
			account === null ||
			account.userId !== change.personId ||
			account.providerId !== change.provider ||
			recorded.length !== 2 ||
			!['intent', 'outcome'].every((phase) =>
				recorded.some(
					(row) =>
						row.phase === phase &&
						row.actorUserId === change.personId &&
						row.targetId === change.provider,
				),
			)
		)
			throw new Error('Login link outcome could not be confirmed');
	}
	if (method !== undefined && state.loginLink.kind === 'none') {
		const actor = state.issuedSessions[0]?.personId ?? 'anonymous';
		const outcome =
			response.headers.has('set-cookie') && state.issuedSessions.length > 0
				? 'succeeded'
				: 'failed';
		requireStoredValue(
			await configuration.store.bootstrap.recordSignIn({ actor, outcome, method }),
		);
	}
}

export async function socialLinkRefusal(input: {
	readonly request: Request;
	readonly provider: SignInProvider;
	readonly configuration: SignInHttpConfiguration;
}): Promise<Response | null> {
	const { request, provider, configuration } = input;
	const persons = personSessionPorts(configuration.store.persons);
	const current = await provider.api.getSession({ headers: request.headers });
	if (
		current === null ||
		!(await persons.isPersonSessionActive(current.user.id, current.session.id))
	)
		return Response.json({ error: 'not-allowed' }, { status: 403 });
	// Linking another sign-in provider is a credential change: it needs this session's
	// recent second factor, as every other change on /me does.
	const factors = requireStoredValue(
		await configuration.store.factors.readSession(
			personIdSchema.parse(current.user.id),
			uuid7Schema.parse(current.session.id),
		),
	);
	if (
		factors === null ||
		decideRecentSecondFactor({
			now: configuration.platform.clock.now(),
			confirmation: factors.confirmation,
		}).kind !== 'confirmed'
	)
		return Response.json(
			{ code: 'SECOND_FACTOR_REQUIRED', message: 'secondFactorRequired' },
			{ status: 403, headers: { 'cache-control': 'no-store' } },
		);
	return null;
}

/**
 * The client an `Authorization` header names as a Basic credential, decoded by the provider's own
 * decoder (`@better-auth/core` 1.7.11 `dist/oauth2/basic-credentials.mjs:48-60`, which the
 * oauth-provider's client authentication also uses), so this wrapper and the provider never disagree
 * on which client a header names. A header that decoder refuses names none here, and the provider
 * then refuses it itself as `invalid_client` with a Basic challenge (oauth-provider 1.7.11
 * `dist/utils-vIo_wPv5.mjs:607-621`).
 */
export function basicClientId(authorization: string | null): string | undefined {
	if (authorization === null) return undefined;
	try {
		return decodeBasicCredentials(authorization).clientId;
	} catch {
		return undefined;
	}
}
