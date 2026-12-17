import { decodeBasicCredentials } from '@better-auth/core/oauth2';
import { DEVICE_CODE_GRANT_TYPE } from '@better-auth/oauth-provider';
import { decodeJwt, decodeProtectedHeader } from 'jose';

import { respondToDeviceApprovalPage } from '#sign-in-core/better-auth/device-approval-page';
import { renderFactorFormResponse } from '#sign-in-core/better-auth/factor-enrollment-page';
import {
	readFirstPartyWebAuthorization,
	webAuthorizationFactorSatisfied,
	recheckFirstPartyWebGrant,
} from '#sign-in-core/better-auth/first-party-web-authorization';
import { releaseMachineTokenResponse } from '#sign-in-core/better-auth/machine-token-release';
import { respondToMcpPortalMint } from '#sign-in-core/better-auth/mcp-portal-mint-edge';
import {
	minimalOwnerPage,
	ownerAuthorizationContinuation,
} from '#sign-in-core/better-auth/minimal-owner-pages';
import { respondToOrganizationAdminPage } from '#sign-in-core/better-auth/organization-admin-http-route';
import { organizationAdminPagePath } from '#sign-in-core/better-auth/organization-admin-page';
import {
	createOrganizationRevisionDrainTarget,
	createOrganizationFleetCallRunner,
} from '#sign-in-core/better-auth/organization-fleet-call-guard';
import { organizationChoiceAllows } from '#sign-in-core/better-auth/organization-permission-check';
import { readNativeOrganizationSessionView } from '#sign-in-core/better-auth/organization-read-session';
import { bootstrapOwnerClient } from '#sign-in-core/better-auth/owner-client-bootstrap';
import { completePasskeySignIn } from '#sign-in-core/better-auth/passkey-sign-in-completion';
import { respondToPersonLinkMint } from '#sign-in-core/better-auth/person-link-mint-edge';
import {
	createSignInProvider,
	type SignInProviderProps,
} from '#sign-in-core/better-auth/provider-configuration';
import {
	createProviderRequestState,
	recordCommittedFences,
	type ProviderRequestState,
} from '#sign-in-core/better-auth/provider-request-state';
import { readProviderRouterBody } from '#sign-in-core/better-auth/provider-router-body';
import {
	approvalContinuationLandingPath,
	readApprovalContinuation,
	routeAnswer,
	matchContributedPage,
	collectContributedScripts,
	routeContextDestination,
	type ServerRouteAdmissionDescriptor,
	readSignedInNavigationAccount,
	resolveSignedInNavigationTarget,
	respondToSignedInNavigation,
	signedInNavigationMembership,
	type ApprovalContinuation,
} from '#sign-in-core/better-auth/sign-in-navigation';
import { respondToStagingVerificationEntry } from '#sign-in-core/better-auth/staging-verification-entry';
import {
	agentRegistrationPorts,
	personSessionPorts,
	workspaceResourcePorts,
	requireStoredValue,
} from '#sign-in-core/better-auth/store-result-adapters';
import type { PersonTokenHeader_Deserialize } from '#sign-in-core/central-link/generated/central-sign-in.gen';
import {
	createPerUserComposeRateLimiter,
	respondToUiComposeRequest,
	uiComposePath,
	type ComposeRateLimitChecker,
	type ComposeRateLimitPolicy,
	type ComposerProxyTarget,
} from '#sign-in-core/composer-edge/sign-in-compose-route';
import { deriveOriginTopology } from '#sign-in-core/contracts/deployment-configuration';
import { matchMcpPortalMintPath } from '#sign-in-core/contracts/mcp-portal-mint';
import { mintPageNonce } from '#sign-in-core/contracts/page-nonce';
import { matchPersonLinkTokenPath } from '#sign-in-core/contracts/person-link-mint';
import { organizationPeoplePermission } from '#sign-in-core/contracts/sign-in-navigation';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { signedInRouteContextPath } from '#sign-in-core/contracts/sign-in-route-bundles';
import { noopSignInTracer, type SignInTracer } from '#sign-in-core/contracts/sign-in-tracing';
import type { StagingVerificationSecret } from '#sign-in-core/contracts/staging-verification-secret';
import { parseDeviceUserCode } from '#sign-in-core/machine-login/device-user-code';
import { guardMachineLoginDecisions } from '#sign-in-core/machine-login/fleet-guarded-machine-decisions';
import { machineDeviceRequestIsValid } from '#sign-in-core/machine-login/machine-device-requests';
import { fleetLoginDiscoveryResponseSchema } from '#sign-in-core/machine-login/machine-login-contracts';
import * as connectorCallback from '#sign-in-core/mcp-portal-callback/connector-callback-contracts';
import { connectorOAuthCallbackPath } from '#sign-in-core/mcp-portal-callback/connector-callback-path';
import { respondToConnectorOAuthCallback } from '#sign-in-core/mcp-portal-callback/connector-oauth-callback-route';
import { runAuthorizationRevisionDrain } from '#sign-in-core/organizations/authorization-revision-drainer';
import type { OrganizationFleetState } from '#sign-in-core/organizations/organization-provisioning';
import { renderAuthErrorPage, renderConsentPage } from '#sign-in-core/pages/auth-error-page';
import { pageAssetResponse } from '#sign-in-core/pages/page-document';
import {
	admitSignInRequest,
	providerLimitedResponse,
} from '#sign-in-core/request-limits/sign-in-request-admission';
import { temporarilyUnavailableMachineTokenResponse } from '#sign-in-core/response-release/machine-device-response';
import { organizationReadResponse } from '#sign-in-core/response-release/organization-request-errors';
import { signInUnavailableResponse } from '#sign-in-core/response-release/private-response';
import {
	handleSignInRequest,
	isPublicSignInRoute,
} from '#sign-in-core/response-release/sign-in-request-handler';
import {
	accessTokenReleaseClaimsSchema,
	type SignInResponseReleasePorts,
} from '#sign-in-core/response-release/sign-in-response-release';
import { decideRecentSecondFactor } from '#sign-in-core/second-factors/second-factor-step-up';
import {
	isStagingVerificationRequest,
	stagingVerificationOffering,
} from '#sign-in-core/staging-verification/staging-verification-request';
import { readMachineEnrollmentClient } from '#sign-in-core/storage/machine-client-store';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

export type SignInHttpConfiguration = Omit<
	SignInProviderProps,
	'authority' | 'generatedClientId' | 'requestState' | 'tokenClientId'
> & {
	/** The host's separate `STAGING_VERIFICATION_SECRET`; the entry needs it `configured`. */
	readonly stagingVerificationSecret?: StagingVerificationSecret;
};

export {
	createPerUserComposeRateLimiter,
	uiComposePath,
	type ComposeRateLimitChecker,
	type ComposeRateLimitPolicy,
	type ComposerProxyTarget,
};

/** Real Better Auth HTTP always returns through the portable release fence. No raw person API is published. */
export type { ServerRouteAdmissionDescriptor };
export interface SignInHttpHandlerOptions {
	readonly extraSignedInRoutes?: readonly ServerRouteAdmissionDescriptor[];
	readonly vaultOAuthCallback?: connectorCallback.VaultOAuthCallbackClient | undefined;
	readonly tracer?: SignInTracer | undefined;
	/** The host keeps work alive past the response: `waitUntil` on Workers, tracked on Node. */
	readonly deferAfterResponse?: (work: Promise<unknown>) => void;
	/** Optional stateless composer proxy upstream for same-origin `POST /api/ui/compose`. */
	readonly composerProxy?: ComposerProxyTarget | undefined;
	/** Optional per-user sliding-window rate limit for `POST /api/ui/compose` (default 20 / 60s). */
	readonly composeRateLimit?: ComposeRateLimitPolicy | undefined;
	/** Optional externally scoped compose rate-limit checker (e.g. Cloudflare binding or isolate-scoped limiter). */
	readonly checkComposeRateLimit?: ComposeRateLimitChecker | undefined;
}

export function createSignInHttpHandler(
	configurationInput: SignInHttpConfiguration,
	options: SignInHttpHandlerOptions = {},
): (request: Request) => Promise<Response> {
	const extraRoutes = options.extraSignedInRoutes ?? [];
	const assets = collectContributedScripts(extraRoutes);
	const tracer = options.tracer ?? noopSignInTracer;
	const decisions = configurationInput.machineLoginDecisions;
	const runFleetCall = createOrganizationFleetCallRunner(configurationInput);
	const configuration: SignInHttpConfiguration = {
		...configurationInput,
		...(decisions === undefined
			? {}
			: {
					machineLoginDecisions: guardMachineLoginDecisions({ decisions, runFleetCall }),
				}),
	};
	const machineLogin = configuration.configuration.machineLogin;
	const checkComposeRateLimit =
		options.checkComposeRateLimit ??
		createPerUserComposeRateLimiter({
			clock: configuration.platform.clock,
			...(options.composeRateLimit === undefined ? {} : options.composeRateLimit),
		});
	const stagingVerification = stagingVerificationOffering({
		configuration: configuration.configuration,
		secret: configuration.stagingVerificationSecret,
		authSecret: configuration.secret,
		crypto: configuration.platform.crypto,
	});
	return async (incomingRequest: Request): Promise<Response> => {
		const asset = pageAssetResponse(incomingRequest, assets);
		if (asset !== null) return asset;
		const state = createProviderRequestState();
		try {
			return await respondToSignInRequest(incomingRequest, state);
		} finally {
			// r3 section 5: a committed fence change hints a bounded drain once the response is ready;
			// its global due scan also recovers prior deferred rows and missed hints.
			if (state.committedFenceOrganizations.size > 0)
				options.deferAfterResponse?.(
					runAuthorizationRevisionDrain({
						...configuration,
						drainOrganization: createOrganizationRevisionDrainTarget(configuration),
						priorityOrganizationIds: [...state.committedFenceOrganizations],
					}),
				);
		}
	};
	async function respondToSignInRequest(
		incomingRequest: Request,
		state: ProviderRequestState,
	): Promise<Response> {
		const persons = personSessionPorts(configuration.store.persons);
		let passkeyAuditPending = false;
		let machineToken = false;
		try {
			// Tier-1 staging only. Not offered, or reached under another origin, this path meets the
			// same 404 as any unoffered route, counted as ordinary traffic.
			const stagingRequest = isStagingVerificationRequest(incomingRequest, stagingVerification);
			const contribution = matchContributedPage(extraRoutes, new URL(incomingRequest.url));
			const admission = await admitSignInRequest({
				request: incomingRequest,
				platform: configuration.platform,
				offering: {
					stagingVerificationEntry: stagingRequest,
					contributedPage: contribution !== undefined,
				},
			});
			if (admission.kind === 'refused')
				return connectorCallback.protectAdmissionRefusal(incomingRequest, admission.response);
			const request = admission.request;
			const url = new URL(request.url);
			const topology = deriveOriginTopology(configuration.configuration);

			const authorizationUrl = new URL(request.url);
			if (url.pathname === '/api/auth/oauth2/authorize') {
				if (request.method === 'POST')
					authorizationUrl.search = new URLSearchParams(await request.clone().text()).toString();
				else if (request.method !== 'GET') return invalidRequestResponse();
			}
			const webAuthorization =
				url.pathname === '/api/auth/oauth2/authorize'
					? readFirstPartyWebAuthorization(authorizationUrl.href, configuration.configuration)
					: ({ kind: 'absent' } as const);
			if (webAuthorization.kind === 'refused') return invalidRequestResponse();
			if (stagingRequest && stagingVerification.kind === 'offered')
				return await respondToStagingVerificationEntry({
					request,
					offering: stagingVerification,
					provider: { ...configuration, requestState: state },
				});
			const readCurrentAccount = (): ReturnType<typeof readSignedInNavigationAccount> =>
				createSignInProvider({
					...configuration,
					requestState: state,
					authority: { kind: 'public' },
				})
					.api.getSession({
						headers: request.headers,
						query: { disableCookieCache: true, disableRefresh: true },
					})
					.then((session) =>
						readSignedInNavigationAccount({
							session: readNativeOrganizationSessionView(session),
							store: configuration.store,
							clock: configuration.platform.clock,
						}),
					);
			if (url.pathname === connectorOAuthCallbackPath)
				return await respondToConnectorOAuthCallback({
					request,
					issuer: configuration.configuration.issuer,
					...(topology.kind === 'split-origin' ? { appOrigin: topology.appOrigin } : {}),
					readAccount: readCurrentAccount,
					landingPathOf: signedInLandingPath,
					vaultOAuthCallback: options.vaultOAuthCallback,
					tracer,
				});
			if (url.pathname === uiComposePath)
				return await respondToUiComposeRequest({
					expectedOrigin: new URL(configuration.configuration.issuer).origin,
					request,
					readAccount: readCurrentAccount,
					checkRateLimit: checkComposeRateLimit,
					...(options.composerProxy === undefined ? {} : { composerProxy: options.composerProxy }),
				});
			if (
				topology.kind === 'split-origin' &&
				url.pathname === '/machines' &&
				request.method === 'GET'
			)
				return seeOtherPath(topology.appOrigin + url.pathname);
			if (
				!isPublicSignInRoute(
					url.pathname,
					request.method,
					machineLogin !== undefined,
					contribution !== undefined,
				)
			)
				return Response.json({ error: 'not-found' }, { status: 404 });
			if (topology.kind === 'split-origin') {
				const target = resolveSignedInNavigationTarget(url.pathname);
				if (
					(target !== null && target.page !== '/me') ||
					url.pathname === organizationAdminPagePath ||
					contribution !== undefined
				)
					return seeOtherPath(topology.appOrigin + url.pathname);
			}
			if (request.method === 'GET' && url.pathname === '/') {
				const account = await readCurrentAccount();
				if (
					account !== null &&
					signedInLandingPath(account) === '/approvals' &&
					topology.kind === 'split-origin'
				)
					return seeOtherPath(topology.appOrigin + '/');
				return seeOtherPath(account === null ? '/sign-in' : signedInLandingPath(account));
			}
			if (request.method === 'GET' && url.pathname === '/api/auth/error')
				return renderAuthErrorPage({
					nonce: mintPageNonce(configuration.platform.crypto),
					error: url.searchParams.get('error'),
				});
			if (request.method === 'GET' && url.pathname === '/consent') {
				const account = await readCurrentAccount();
				if (account === null) return seeOtherPath('/sign-in');
				const active = account.activeOrganization;
				const enrolled = account.factorPage === 'confirmed' || account.factorPage === 'confirm';
				return renderConsentPage({
					nonce: mintPageNonce(configuration.platform.crypto),
					hasActiveOrganization: active !== null && enrolled,
					showOrganizationAdmin: active?.role === 'owner',
					showPeopleLink:
						active !== null && organizationChoiceAllows(active.role, organizationPeoplePermission),
					showMachinesLink:
						active !== null &&
						machineLogin !== undefined &&
						organizationChoiceAllows(active.role, 'machine:enroll'),
				});
			}
			if (machineLogin !== undefined && url.pathname === '/.well-known/fleet-login') {
				if (!(await machineDeviceRequestIsValid(request, false))) return invalidRequestResponse();
				return Response.json(
					fleetLoginDiscoveryResponseSchema.parse({
						client_id: machineLogin.routerClientId,
						link_url: machineLogin.linkUrlTemplate,
					}),
					{ headers: { 'cache-control': 'no-store' } },
				);
			}
			if (machineLogin !== undefined && url.pathname === '/device') {
				if (!(await machineDeviceRequestIsValid(request, false))) return invalidRequestResponse();
				return await respondToDeviceApprovalPage({
					request,
					configuration,
					provider: createSignInProvider({
						...configuration,
						requestState: state,
						authority: { kind: 'public' },
					}),
					signIn: async (inner) => {
						const innerState = createProviderRequestState();
						try {
							return await respondToSignInRequest(inner, innerState);
						} finally {
							recordCommittedFences(state, {
								organizationIds: [...innerState.committedFenceOrganizations],
							});
						}
					},
				});
			}
			passkeyAuditPending = url.pathname === '/api/auth/passkey/verify-authentication';
			const mcpMint = matchMcpPortalMintPath(url.pathname);
			const personLinkMint = matchPersonLinkTokenPath(url.pathname);
			if (mcpMint?.kind === 'mint' || personLinkMint?.kind === 'mint') {
				const edge = {
					request,
					configuration: configuration.configuration,
					platform: configuration.platform,
					store: configuration.store,
					provider: createSignInProvider({
						...configuration,
						requestState: state,
						authority: { kind: 'public' },
					}),
					runFleetCall,
					tracer,
				};
				if (mcpMint?.kind === 'mint')
					return await respondToMcpPortalMint({ ...edge, route: mcpMint.route });
				if (personLinkMint?.kind === 'mint')
					return await respondToPersonLinkMint({
						...edge,
						client: personLinkMint.client,
						organizationSegment: personLinkMint.organizationSegment,
					});
			}
			if (url.pathname === organizationAdminPagePath)
				return await respondToOrganizationAdminPage({ request, state, configuration, tracer });
			// `/approvals/<requestId>` serves the `/approvals` page focused on that request (D118);
			// route admission already refused every other path under `/approvals/`.
			const contextOnly = url.pathname === signedInRouteContextPath;
			if (contextOnly && request.headers.has('authorization'))
				return routeAnswer({ kind: 'refused' }, 403);
			const destination = contextOnly ? routeContextDestination(url) : url;
			if (destination === null) return routeAnswer({ kind: 'refused' }, 404);
			const extra = contextOnly ? matchContributedPage(extraRoutes, destination) : contribution;
			const signedInTarget = resolveSignedInNavigationTarget(destination.pathname);
			const page =
				signedInTarget?.page ??
				(destination.pathname === organizationAdminPagePath
					? organizationAdminPagePath
					: extra?.bootstrapAndCsp.navigationPage);
			if (page !== undefined)
				return await respondToSignedInNavigation({
					page,
					contextOnly,
					...(extra === undefined ? {} : { contribution: extra }),
					...(signedInTarget?.kind === 'focusedApproval'
						? { focusedApprovalId: signedInTarget.focusedApprovalId }
						: {}),
					url: destination,
					headers: request.headers,
					readAccount:
						contextOnly || extra !== undefined
							? readCurrentAccount
							: async () =>
									readSignedInNavigationAccount({
										session: await createSignInProvider({
											...configuration,
											requestState: state,
											authority: { kind: 'public' },
										}).api.readShellSession({ headers: request.headers }),
										store: configuration.store,
										clock: configuration.platform.clock,
									}),
					store: configuration.store,
					platform: configuration.platform,
					machineLoginEnabled: machineLogin !== undefined,
					centralWebSocketOrigin: configuration.configuration.centralWebSocketOrigin,
					...(topology.kind === 'split-origin' ? { appOrigin: topology.appOrigin } : {}),
					...(page === '/approvals' && machineLogin !== undefined
						? {
								routerClientId: machineLogin.routerClientId,
								openDatabase: configuration.openDatabase,
							}
						: {}),
				});
			if (contextOnly) return routeAnswer({ kind: 'refused' }, 404);
			const factorRoute = url.pathname.startsWith('/api/auth/two-factor/');
			const ownerPage =
				request.method === 'GET' && ['/sign-in', '/owner-ready'].includes(url.pathname);
			const deviceRequest =
				machineLogin !== undefined && (factorRoute || ownerPage)
					? url.searchParams.get('device')
					: null;
			const deviceUserCode = parseDeviceUserCode(deviceRequest);
			if (
				deviceRequest !== null &&
				(deviceUserCode === null ||
					url.searchParams.has('authorize') ||
					(ownerPage && url.searchParams.has('client_id')) ||
					url.searchParams.getAll('device').length !== 1)
			)
				return invalidRequestResponse();
			// D118's `approval=` continuation follows `device=`: one canonical request ID, never
			// beside another continuation, refused before any session read or factor effect.
			const approvalContinuation: ApprovalContinuation =
				factorRoute || ownerPage ? readApprovalContinuation(url) : { kind: 'absent' };
			if (approvalContinuation.kind === 'refused') return invalidRequestResponse();
			const approvalRequestId =
				approvalContinuation.kind === 'approval' ? approvalContinuation.requestId : null;

			// Validate continuation before any native factor mutation, not after
			// confirmation has already rotated the browser's session cookie.
			const factorContinuation = factorRoute
				? ownerAuthorizationContinuation(url, configuration.configuration, 'factor')
				: null;
			if (factorContinuation?.kind === 'refused') return invalidRequestResponse();
			const factorResume =
				factorContinuation?.kind === 'resume' ? factorContinuation.authorization : null;
			const factorResumeProfile =
				factorContinuation?.kind === 'resume' ? factorContinuation.profile : undefined;
			if (url.pathname === '/api/auth/link-social') {
				// The provider refuses a body at parse time, before its session check; so must this
				// wrapper, before its own live-session check can answer first.
				const body = await readProviderRouterBody(request);
				if (body.kind === 'refused') return body.response;
				if (
					body.kind === 'json' &&
					body.payload !== null &&
					typeof body.payload === 'object' &&
					Object.hasOwn(body.payload, 'idToken')
				)
					return Response.json({ error: 'redirect-linking-required' }, { status: 400 });
			}
			if (ownerPage) {
				// Validated before any session read, so a refused continuation has no effect.
				const pageContinuation = ownerAuthorizationContinuation(
					url,
					configuration.configuration,
					'page',
				);
				if (pageContinuation.kind === 'refused') return invalidRequestResponse();
				if (
					url.pathname === '/sign-in' &&
					pageContinuation.kind === 'absent' &&
					deviceUserCode === null &&
					!url.searchParams.has('error')
				) {
					const existingAccount = await readCurrentAccount();
					if (existingAccount !== null)
						return seeOtherPath(
							approvalRequestId === null
								? signedInLandingPath(existingAccount)
								: approvalContinuationLandingPath(existingAccount, url, approvalRequestId).location,
						);
				}
				let createOrganization = false;
				let organizationSetup:
					| { readonly organizationId: string; readonly state: OrganizationFleetState }
					| undefined;
				let account = url.pathname === '/owner-ready' ? await readCurrentAccount() : null;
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
				if (deviceUserCode !== null && activeOrganizationId !== null)
					return seeOtherPath(`/device?user_code=${encodeURIComponent(deviceUserCode)}`);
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
				createOrganization =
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
				// and a person with only an authenticator app goes straight to the app code.
				const hasEnrolledPasskey =
					account?.factorPage === 'confirm'
						? requireStoredValue(
								await configuration.store.passkeys.listForPerson(
									personIdSchema.parse(account.userId),
								),
							).length > 0
						: undefined;
				return minimalOwnerPage({
					crypto: configuration.platform.crypto,
					memberships,
					activeOrganizationId,
					selectionRequired,
					...(organizationSetup === undefined ? {} : { organizationSetup }),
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
					...(deviceUserCode === null ? {} : { deviceUserCode }),
					...(approvalRequestId === null ? {} : { approvalRequestId }),
					resume: pageContinuation.kind === 'resume' ? pageContinuation.authorization : null,
					resumeProfile: pageContinuation.kind === 'resume' ? pageContinuation.profile : undefined,
				});
			}
			const body =
				url.pathname === '/api/auth/oauth2/token'
					? new URLSearchParams(await request.clone().text())
					: undefined;
			const tokenClientId =
				body?.get('client_id') ?? basicClientId(request.headers.get('authorization'));
			const grant = body?.get('grant_type');
			if (machineLogin !== undefined && body !== undefined) {
				machineToken = grant === DEVICE_CODE_GRANT_TYPE;
				if (grant === 'refresh_token' && tokenClientId !== undefined && tokenClientId !== null) {
					// A lookup failure for a machine candidate must still get the machine retry response.
					machineToken = tokenClientId !== configuration.configuration.ownerFleetCliClientId;
					machineToken =
						(await readMachineEnrollmentClient({
							openDatabase: configuration.openDatabase,
							clientId: tokenClientId,
						})) !== null;
				}
			}
			if (
				machineToken &&
				(!request.headers
					.get('content-type')
					?.toLowerCase()
					.startsWith('application/x-www-form-urlencoded') ||
					request.headers.has('authorization') ||
					(body?.has('resource') && body.get('resource') !== machineLogin?.machineAudience))
			)
				return invalidRequestResponse();
			const providerProps = {
				...configuration,
				requestState: state,
				...(webAuthorization.kind === 'web' ? { webAuthorization: webAuthorization.query } : {}),
				...(tokenClientId === null || tokenClientId === undefined ? {} : { tokenClientId }),
			};
			if (url.pathname === '/api/auth/owner/bootstrap')
				return bootstrapOwnerClient({ request, provider: providerProps });
			const provider = createSignInProvider({ ...providerProps, authority: { kind: 'public' } });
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
				delegatedRequest =
					request.method === 'POST'
						? new Request(url, {
								method: 'POST',
								headers: request.headers,
								body: nativeUrl.searchParams.toString(),
							})
						: new Request(nativeUrl, { method: 'GET', headers: request.headers });
			}
			if (url.pathname === '/api/auth/link-social') {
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
				deleteSession: async (sessionId) => {
					recordCommittedFences(state, await persons.deleteSession(sessionId));
				},
				cleanupUnboundPerson: async (personId) => {
					recordCommittedFences(state, await persons.cleanupUnboundPerson(personId));
				},
			};
			const response = await handleSignInRequest({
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
			if (response.status === 429)
				return await renderFactorFormResponse({
					request,
					crypto: configuration.platform.crypto,
					resume: factorResume,
					resumeProfile: factorResumeProfile,
					deviceUserCode: factorRoute ? (deviceUserCode ?? undefined) : undefined,
					approvalRequestId: factorRoute ? (approvalRequestId ?? undefined) : undefined,
					response: providerLimitedResponse({
						response,
						requestClass: admission.requestClass,
						log: configuration.platform.log,
					}),
				});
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
			if (url.pathname === '/api/auth/passkey/verify-authentication') {
				// Completion owns this attempt, including an unavailable audit write.
				passkeyAuditPending = false;
				await completePasskeySignIn({
					response,
					issuedSessions: state.issuedSessions,
					recordSignIn: async (record) =>
						requireStoredValue(await configuration.store.bootstrap.recordSignIn(record)),
				});
			}
			return await renderFactorFormResponse({
				request,
				response,
				crypto: configuration.platform.crypto,
				resume: factorResume,
				resumeProfile: factorResumeProfile,
				deviceUserCode: factorRoute ? (deviceUserCode ?? undefined) : undefined,
				approvalRequestId: factorRoute ? (approvalRequestId ?? undefined) : undefined,
			});
		} catch {
			const deletedSessions = await Promise.allSettled(
				state.issuedSessions.map((session) => persons.deleteSession(session.sessionId)),
			);
			const deletedPeople = await Promise.allSettled(
				state.createdUserIds.map((personId) => persons.cleanupUnboundPerson(personId)),
			);
			for (const result of [...deletedSessions, ...deletedPeople]) {
				if (result.status === 'fulfilled') recordCommittedFences(state, result.value);
			}
			if (passkeyAuditPending)
				// A release rejection skips completion. Attempt its failed record after cleanup;
				// either an unavailable store result or a rejection still leaves the same 503.
				await Promise.allSettled([
					configuration.store.bootstrap.recordSignIn({
						actor: 'anonymous',
						outcome: 'failed',
						method: 'passkey',
					}),
				]);
			return machineToken
				? temporarilyUnavailableMachineTokenResponse()
				: organizationReadResponse(incomingRequest, signInUnavailableResponse());
		}
	}
}

/** The handler's generic client-input refusal, before any effect: 400 `invalid-request`, no store, no cookie. */
function invalidRequestResponse(): Response {
	return Response.json(
		{ error: 'invalid-request' },
		{ status: 400, headers: { 'cache-control': 'no-store' } },
	);
}

function seeOtherPath(location: string): Response {
	return new Response(null, {
		status: 303,
		headers: { location, 'cache-control': 'no-store' },
	});
}

function signedInLandingPath(
	account: NonNullable<Awaited<ReturnType<typeof readSignedInNavigationAccount>>>,
): '/owner-ready' | '/approvals' {
	const enrolled = account.factorPage === 'confirmed' || account.factorPage === 'confirm';
	if (account.activeOrganization === null || !enrolled) return '/owner-ready';
	return '/approvals';
}

/**
 * The client an `Authorization` header names as a Basic credential, decoded by the provider's own
 * decoder (`@better-auth/core` 1.7.11 `dist/oauth2/basic-credentials.mjs:48-60`, which the
 * oauth-provider's client authentication also uses), so this wrapper and the provider never disagree
 * on which client a header names. A header that decoder refuses names none here, and the provider
 * then refuses it itself as `invalid_client` with a Basic challenge (oauth-provider 1.7.11
 * `dist/utils-vIo_wPv5.mjs:607-621`).
 */
function basicClientId(authorization: string | null): string | undefined {
	if (authorization === null) return undefined;
	try {
		return decodeBasicCredentials(authorization).clientId;
	} catch {
		return undefined;
	}
}
