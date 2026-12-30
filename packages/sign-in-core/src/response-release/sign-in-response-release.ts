import { workspaceResourceIdentifier } from '@agent-collaboration/tool-access/contracts';
import { z } from 'zod';

import type { AgentRegistration } from '#sign-in-core/agent-clients/agent-registration';
import {
	workspaceResourceHasIssuancePolicy,
	type WorkspaceResource,
} from '#sign-in-core/agent-clients/workspace-resource';
import type { FirstPartyWebClientConfig } from '#sign-in-core/contracts/deployment-configuration';
import {
	decidePersonFleetRelease,
	type PersonFleetReleaseRefusal,
} from '#sign-in-core/response-release/person-fleet-release';
import { tokenTemporarilyUnavailableResponse } from '#sign-in-core/response-release/private-response';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

export const accessTokenReleaseClaimsSchema = z.looseObject({
	iss: z.string(),
	sub: z.string(),
	aud: z.string(),
	iat: z.number().int(),
	exp: z.number().int(),
	client_id: z.string(),
	azp: z.string(),
	sid: z.string().optional(),
	organization_id: z.string().optional(),
	workspace_id: z.string().optional(),
});
export type AccessTokenReleaseClaims = z.infer<typeof accessTokenReleaseClaimsSchema>;

/** What a token response was asked for; a person's refresh is told apart so a fault stays retryable. */
export type ReleasedTokenGrant =
	| 'client_credentials'
	| 'person'
	| 'person-refresh'
	| 'introspection'
	| 'none';
/** `unavailable` is a store or deployment fault, which says nothing about the person. */
export type PersonFleetReleaseAuthority = 'active' | 'inactive' | 'unavailable';

export interface IssuedPersonSession {
	readonly personId: string;
	readonly sessionId: string;
}
export interface SignInResponseReleasePorts {
	readonly issuer: string;
	readonly toolPortalOrigin: string;
	readonly requestedResource: string | null;
	readonly managementAudience: string;
	readonly centralAdminAudience: string;
	readonly firstPartyWebClients?: readonly FirstPartyWebClientConfig[];
	readonly recheckWebSessionGrant?: (claims: AccessTokenReleaseClaims) => Promise<boolean>;
	/** The one client a refresh credential may be released to. */
	readonly ownerFleetCliClientId: string;
	readonly accessTokenSeconds: number;
	readonly now: () => number;
	readonly inspectSignedToken: (token: string) => AccessTokenReleaseClaims;
	readonly readAgent: (clientId: string) => Promise<AgentRegistration | null>;
	readonly readWorkspaceResource: (identifier: string) => Promise<WorkspaceResource | null>;
	readonly isPersonSessionActive: (personId: string, sessionId: string) => Promise<boolean>;
	readonly isPersonOrganizationSessionActive: (
		personId: string,
		sessionId: string,
		organizationId: string,
	) => Promise<boolean>;
	/**
	 * Whether this token could still be issued now. `sid` names a CLI login, or a browser session
	 * for every other person-fleet token.
	 */
	readonly checkPersonFleetReleaseAuthority: (
		personId: string,
		sid: string,
		organizationId: OrganizationId,
	) => Promise<PersonFleetReleaseAuthority>;
	readonly deleteSession: (sessionId: string) => Promise<void>;
	readonly cleanupUnboundPerson: (personId: string) => Promise<void>;
}

/** This is the outermost fence, after the real provider's insert/sign/inspection and before response release. */
export async function releaseSignInResponse(props: {
	readonly response: Response;
	readonly tokenGrant: ReleasedTokenGrant;
	readonly issuedSessions: readonly IssuedPersonSession[];
	readonly createdUserIds: readonly string[];
	readonly ports: SignInResponseReleasePorts;
}): Promise<Response> {
	async function refuse(
		error: 'invalid_client' | 'invalid_target' | 'invalid_grant' | 'not-allowed',
	): Promise<Response> {
		await Promise.all(
			props.issuedSessions.map((session) => props.ports.deleteSession(session.sessionId)),
		);
		await Promise.all(
			props.createdUserIds.map((personId) => props.ports.cleanupUnboundPerson(personId)),
		);
		return Response.json(
			{ error },
			{ status: error === 'not-allowed' ? 403 : 400, headers: { 'cache-control': 'no-store' } },
		);
	}
	/** Only a refused person ends a refresh; an elapsed deadline or an unread store is retryable. */
	async function refusePersonFleet(
		reason: PersonFleetReleaseRefusal | 'authority-inactive' | 'authority-unavailable',
	): Promise<Response> {
		const retryable =
			reason === 'snapshot-elapsed' ||
			reason === 'native-expired' ||
			reason === 'authority-unavailable';
		return props.tokenGrant === 'person-refresh' && retryable
			? tokenTemporarilyUnavailableResponse()
			: refuse('invalid_grant');
	}
	try {
		const sessionsActive = await Promise.all(
			props.issuedSessions.map((session) =>
				props.ports.isPersonSessionActive(session.personId, session.sessionId),
			),
		);
		if (sessionsActive.some((active) => !active)) return refuse('not-allowed');
		if (props.tokenGrant === 'introspection' && props.response.ok) {
			const body = z
				.looseObject({
					active: z.boolean(),
					sub: z.string().optional(),
					sid: z.string().optional(),
					aud: z.string().optional(),
					exp: z.number().optional(),
					organization_id: z.string().optional(),
				})
				.parse(await props.response.clone().json());
			if (!body.active) return props.response;
			const checkedAt = props.ports.now();
			if (
				body.sub === undefined ||
				body.sid === undefined ||
				body.organization_id === undefined ||
				body.aud !== props.ports.managementAudience ||
				body.exp === undefined ||
				body.exp <= Math.floor(checkedAt / 1000) ||
				!(await props.ports.isPersonOrganizationSessionActive(
					body.sub,
					body.sid,
					body.organization_id,
				))
			)
				return Response.json({ active: false }, { headers: { 'cache-control': 'no-store' } });
			return Response.json({ ...body, checkedAt }, { headers: { 'cache-control': 'no-store' } });
		}
		if (props.tokenGrant === 'introspection') return props.response;
		if (props.tokenGrant === 'none' || !props.response.ok) return props.response;
		const body = z
			.object({ access_token: z.string(), refresh_token: z.unknown().optional() })
			.safeParse(await props.response.clone().json());
		// A success nobody can read is this service's fault, never evidence against the person.
		if (!body.success && props.tokenGrant === 'person-refresh')
			return tokenTemporarilyUnavailableResponse();
		if (!body.success)
			return refuse(props.tokenGrant === 'client_credentials' ? 'invalid_client' : 'invalid_grant');
		const claims = props.ports.inspectSignedToken(body.data.access_token);
		// A refresh credential leaves only with a person-fleet token for the admin audience issued
		// to the fleet CLI; the person-fleet release below then requires its key binding.
		if (
			(body.data.refresh_token !== undefined || props.tokenGrant === 'person-refresh') &&
			((props.tokenGrant !== 'person' && props.tokenGrant !== 'person-refresh') ||
				claims.aud !== props.ports.centralAdminAudience ||
				claims.client_id !== props.ports.ownerFleetCliClientId)
		)
			return refuse('invalid_grant');
		const invalid = props.tokenGrant === 'client_credentials' ? 'invalid_client' : 'invalid_grant';
		if (
			claims.iss !== props.ports.issuer ||
			claims.exp - claims.iat > props.ports.accessTokenSeconds ||
			claims.exp <= claims.iat
		)
			return refuse(invalid);
		if (claims.exp <= Math.floor(props.ports.now() / 1000))
			return props.tokenGrant === 'person-refresh'
				? tokenTemporarilyUnavailableResponse()
				: refuse(invalid);
		if (props.tokenGrant === 'client_credentials') {
			if (
				Object.hasOwn(claims, 'sid') ||
				claims.organization_id === undefined ||
				claims.workspace_id === undefined ||
				props.ports.requestedResource === null ||
				claims.aud !== props.ports.requestedResource ||
				claims.sub !== claims.client_id ||
				claims.azp !== claims.client_id
			)
				return refuse('invalid_client');
			const registration = await props.ports.readAgent(claims.client_id);
			if (
				registration === null ||
				registration.disabled ||
				!registration.registrationComplete ||
				registration.clientId !== claims.client_id ||
				registration.metadata.organizationId !== claims.organization_id
			)
				return refuse('invalid_client');
			const resource = await props.ports.readWorkspaceResource(props.ports.requestedResource);
			if (resource === null || !workspaceResourceHasIssuancePolicy(resource))
				return refuse('invalid_target');
			if (
				resource.identifier !== props.ports.requestedResource ||
				workspaceResourceIdentifier({
					toolPortalOrigin: props.ports.toolPortalOrigin,
					workspaceId: resource.metadata.workspaceId,
				}) !== resource.identifier ||
				resource.metadata.organizationId !== registration.metadata.organizationId ||
				resource.metadata.workspaceId !== claims.workspace_id
			)
				return refuse('invalid_client');
			if (!registration.resourceIds.includes(props.ports.requestedResource))
				return refuse('invalid_target');
		} else {
			const resource = await props.ports.readWorkspaceResource(claims.aud);
			if (resource !== null) return refuse('invalid_target');
			const web = props.ports.firstPartyWebClients?.find(
				(client) => client.audience === claims.aud,
			);
			if (web !== undefined) {
				if (
					claims.client_id !== web.clientId ||
					claims.azp !== web.clientId ||
					claims.aud !== web.origin ||
					props.ports.requestedResource !== web.audience ||
					claims.sid === undefined ||
					claims.exp - claims.iat > 300 ||
					!(await props.ports.isPersonSessionActive(claims.sub, claims.sid))
				)
					return refuse('invalid_grant');
				if (
					props.ports.recheckWebSessionGrant === undefined ||
					!(await props.ports.recheckWebSessionGrant(claims)) ||
					claims.exp <= Math.floor(props.ports.now() / 1000)
				)
					return refuse('invalid_grant');
				return props.response;
			}
			if (claims.aud === props.ports.centralAdminAudience) {
				const release = decidePersonFleetRelease({
					signedClaims: claims,
					now: props.ports.now(),
				});
				if (release.kind === 'refused') return refusePersonFleet(release.reason);
				if (release.personId !== claims.sub) return refuse('invalid_grant');
				const authority = await props.ports.checkPersonFleetReleaseAuthority(
					release.personId,
					release.sessionId,
					release.organizationId,
				);
				if (authority !== 'active') return refusePersonFleet(`authority-${authority}`);
				// The membership read awaited; a signed deadline may have passed meanwhile. Decide
				// the deadlines again on a fresh clock sample, right before release.
				const finalRelease = decidePersonFleetRelease({
					signedClaims: claims,
					now: props.ports.now(),
				});
				if (finalRelease.kind === 'refused') return refusePersonFleet(finalRelease.reason);
				return props.response;
			}
			if (
				claims.sid === undefined ||
				claims.organization_id === undefined ||
				claims.aud !== props.ports.managementAudience ||
				!(await props.ports.isPersonOrganizationSessionActive(
					claims.sub,
					claims.sid,
					claims.organization_id,
				))
			)
				return refuse('invalid_grant');
		}
		return props.response;
	} catch {
		if (props.tokenGrant === 'introspection')
			return Response.json({ active: false }, { headers: { 'cache-control': 'no-store' } });
		if (props.tokenGrant === 'person-refresh') return tokenTemporarilyUnavailableResponse();
		return refuse(props.tokenGrant === 'client_credentials' ? 'invalid_client' : 'invalid_grant');
	}
}
