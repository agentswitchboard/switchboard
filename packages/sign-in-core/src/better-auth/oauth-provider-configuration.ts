import { oauthProvider } from '@better-auth/oauth-provider';
import { APIError } from 'better-auth/api';
import { generateRandomString } from 'better-auth/crypto';

import { agentRegistrationMetadataSchema } from '#sign-in-core/agent-clients/agent-registration';
import { workspaceResourceHasIssuancePolicy } from '#sign-in-core/agent-clients/workspace-resource';
import {
	webAuthorizationFactorSatisfied,
	webAuthorizationQuerySchema,
} from '#sign-in-core/better-auth/first-party-web-authorization';
import { personAccessTokenClaims } from '#sign-in-core/better-auth/person-access-token-claims';
import type { SignInProviderProps } from '#sign-in-core/better-auth/provider-configuration';
import {
	agentRegistrationPorts,
	personSessionPorts,
	workspaceResourcePorts,
	requireStoredValue,
} from '#sign-in-core/better-auth/store-result-adapters';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { parseMachineEnrollmentMetadata } from '#sign-in-core/machine-login/machine-login-contracts';
import {
	MACHINE_ACCESS_TOKEN_TTL_SECONDS,
	MACHINE_REFRESH_TOKEN_TTL_SECONDS,
} from '#sign-in-core/machine-login/machine-token-policy';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';
export function createOAuthProvider(props: SignInProviderProps): ReturnType<typeof oauthProvider> {
	const persons = personSessionPorts(props.store.persons);
	const agents = agentRegistrationPorts(props.store);
	const workspaces = workspaceResourcePorts(props.store);
	const machineLogin = props.configuration.machineLogin;
	const scopeLifetime = `${String(props.configuration.accessTokenSeconds)}s`;
	async function ownerPrivilege(
		userId: string | undefined,
		sessionId: string | undefined,
	): Promise<boolean> {
		if (props.authority.kind === 'public' || userId === undefined || sessionId === undefined)
			return false;
		return (await persons.readOwnerSession(userId, sessionId)) !== null;
	}
	return oauthProvider({
		extensions: [
			{
				claims: {
					accessToken: async (input): Promise<Record<string, unknown>> => {
						if (
							machineLogin !== undefined &&
							parseMachineEnrollmentMetadata(input.metadata) !== null
						)
							return {};
						const claims = await personAccessTokenClaims(input, {
							configuration: props.configuration,
							store: props.store,
							clock: props.platform.clock,
						});
						const expected = props.requestState.cliDeviceOrganizationId;
						if (expected !== undefined && claims.organization_id !== expected)
							throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
						return claims;
					},
				},
			},
		],
		loginPage: '/sign-in',
		consentPage: '/consent',
		// Refresh exists only for the fleet CLI client's grants (t15e); the release fence
		// lets a refresh credential out for no other client or profile.
		grantTypes: ['authorization_code', 'client_credentials', 'refresh_token'],
		scopes: [
			'tool-portal:agent',
			'tool-portal:management',
			'fleet:admin',
			'offline_access',
			'web:session',
		],
		allowDynamicClientRegistration: false,
		cachedTrustedClients: new Set<string>(),
		enforcePerClientResources: true,
		accessTokenExpiresIn:
			machineLogin === undefined
				? props.configuration.accessTokenSeconds
				: MACHINE_ACCESS_TOKEN_TTL_SECONDS,
		m2mAccessTokenExpiresIn: props.configuration.accessTokenSeconds,
		scopeExpirations: {
			'tool-portal:agent': scopeLifetime,
			'tool-portal:management': scopeLifetime,
			'fleet:admin': scopeLifetime,
		},
		resources: [
			...(props.configuration.firstPartyWebClients ?? []).map((client) => ({
				identifier: client.audience,
				accessTokenTtl: Math.min(props.configuration.accessTokenSeconds, 300),
				allowedScopes: ['web:session'],
			})),
			...(machineLogin === undefined
				? []
				: [
						{
							identifier: machineLogin.machineAudience,
							accessTokenTtl: MACHINE_ACCESS_TOKEN_TTL_SECONDS,
							refreshTokenTtl: MACHINE_REFRESH_TOKEN_TTL_SECONDS,
							allowedScopes: ['offline_access'],
						},
					]),
			{
				identifier: props.configuration.managementAudience,
				accessTokenTtl: props.configuration.accessTokenSeconds,
				allowedScopes: ['tool-portal:management'],
			},
			// Person-fleet tokens are always key-bound: central verifies the DPoP proof itself.
			{
				identifier: props.configuration.centralAdminAudience,
				accessTokenTtl: props.configuration.accessTokenSeconds,
				// Better Auth stores a refresh row with the scopes this list admits; without
				// offline_access a refresh could not rotate (t15e). Central ignores `scope`.
				allowedScopes: ['fleet:admin', 'offline_access'],
				dpopBoundAccessTokensRequired: true,
			},
		],
		generateClientId: () => props.generatedClientId ?? props.platform.ids.nextId(),
		generateClientSecret: () => {
			const clientId = props.generatedClientId;
			if (!props.configuration.firstPartyWebClients?.some((client) => client.clientId === clientId))
				return generateRandomString(32);
			const secret =
				clientId === undefined ? undefined : props.firstPartyWebClientSecrets?.[clientId];
			if (secret === undefined || secret.length < 32)
				throw new APIError('SERVICE_UNAVAILABLE', { message: 'web-client-secret-unavailable' });
			return secret;
		},
		clientPrivileges: async ({ user, session }) => ownerPrivilege(user?.id, session?.id),
		resourcePrivileges: async ({ user, session }) => ownerPrivilege(user?.id, session?.id),
		async customAccessTokenClaims({ user, metadata, resources }): Promise<Record<string, unknown>> {
			if (machineLogin !== undefined && parseMachineEnrollmentMetadata(metadata) !== null)
				return {};
			if (user !== undefined && user !== null) {
				const requestedWorkspaces = await Promise.all(
					(resources ?? []).map((identifier: string) => workspaces.read(identifier)),
				);
				if (requestedWorkspaces.some((resource) => resource !== null))
					throw new APIError('BAD_REQUEST', { error: 'invalid_target' });
				if (!(await persons.ensurePersonActive(user.id)))
					throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
				return {};
			}
			const registration = agentRegistrationMetadataSchema.safeParse(metadata);
			if (!registration.success || props.tokenClientId === undefined)
				throw new APIError('BAD_REQUEST', { error: 'invalid_client' });
			const current = await agents.read(props.tokenClientId);
			if (
				current === null ||
				current.disabled ||
				!current.registrationComplete ||
				current.metadata.organizationId !== registration.data.organizationId
			)
				throw new APIError('BAD_REQUEST', { error: 'invalid_client' });
			if (resources?.length !== 1) throw new APIError('BAD_REQUEST', { error: 'invalid_target' });
			const identifier = resources[0];
			if (identifier === undefined || !current.resourceIds.includes(identifier))
				throw new APIError('BAD_REQUEST', { error: 'invalid_target' });
			const resource = await workspaces.read(identifier);
			if (
				resource === null ||
				!workspaceResourceHasIssuancePolicy(resource) ||
				resource.metadata.organizationId !== current.metadata.organizationId
			)
				throw new APIError('BAD_REQUEST', { error: 'invalid_target' });
			return {
				organization_id: current.metadata.organizationId,
				workspace_id: resource.metadata.workspaceId,
			};
		},
		customTokenResponseFields: async ({
			metadata,
			verificationValue,
			user,
		}): Promise<Record<string, unknown>> => {
			const webClient = props.configuration.firstPartyWebClients?.find(
				(client) => client.clientId === verificationValue?.query.client_id,
			);
			if (webClient !== undefined) {
				if (user === undefined || user === null || verificationValue?.sessionId === undefined)
					throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
				const factors = requireStoredValue(
					await props.store.factors.readSession(
						personIdSchema.parse(user.id),
						uuid7Schema.parse(verificationValue.sessionId),
					),
				);
				const query = webAuthorizationQuerySchema.parse(verificationValue.query);
				if (
					factors === null ||
					!webAuthorizationFactorSatisfied({
						query,
						confirmation: factors.confirmation,
						now: props.platform.clock.now(),
					})
				)
					throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
				props.requestState.webSessionGrant = {
					kind: 'web',
					query,
					personId: personIdSchema.parse(user.id),
					sessionId: uuid7Schema.parse(verificationValue.sessionId),
				};
			}
			const enrollment = parseMachineEnrollmentMetadata(metadata);
			return enrollment === null || machineLogin === undefined
				? {}
				: { machine_client_id: enrollment.enrollmentId };
		},
	});
}
