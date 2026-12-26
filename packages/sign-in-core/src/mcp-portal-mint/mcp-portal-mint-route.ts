import {
	mcpConnectGrantTokenClaimsSchema,
	mcpConnectGrantAudience,
	mcpConnectGrantLifetimeSeconds,
	mcpConnectGrantProfile,
	mcpPortalCallerTokenClaimsSchema,
	mcpPortalSubject,
	mcpPortalTokenAudience,
	mcpPortalTokenMaxLifetimeSeconds,
	mcpPortalTokenProfile,
	type McpConnectGrantTokenClaims,
	type McpPortalCallerTokenClaims,
} from '@agent-collaboration/tool-access/contracts';
import { z } from 'zod';

import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import {
	mcpConnectGrantRequestSchema,
	mcpPortalTokenRequestSchema,
	type PersonMcpMintRoute,
} from '#sign-in-core/contracts/mcp-portal-mint';
import { decidePersonFleetIssuance } from '#sign-in-core/organizations/person-fleet-issuance';
import type { PersonLinkMintBody } from '#sign-in-core/person-link/person-link-mint-body';
import {
	authenticatePersonMint,
	personLinkMintRefusal,
	refusalForClaims,
	type PersonLinkMintPorts,
	type PersonLinkMintRefusal,
} from '#sign-in-core/person-link/person-link-mint-route';

export type McpMintDecision =
	| PersonLinkMintRefusal
	| { readonly kind: 'portal'; readonly claims: McpPortalCallerTokenClaims }
	| { readonly kind: 'connect'; readonly claims: McpConnectGrantTokenClaims };

export async function decideMcpPortalMint(props: {
	readonly method: string;
	readonly headers: Headers;
	readonly route: PersonMcpMintRoute;
	readonly readBody: () => Promise<PersonLinkMintBody>;
	readonly configuration: Pick<SignInConfiguration, 'issuer' | 'accessTokenSeconds'>;
	readonly ports: PersonLinkMintPorts;
}): Promise<McpMintDecision> {
	const { route, ports, configuration, headers } = props;
	const cli = route.kind === 'portal' && (headers.has('authorization') || headers.has('dpop'));
	const bodySchema =
		route.kind === 'portal'
			? mcpPortalTokenRequestSchema
					.transform(() => route.workspaceSegment)
					.pipe(z.uuidv7())
					.transform((workspaceId) => ({ kind: 'portal' as const, workspaceId }))
			: mcpConnectGrantRequestSchema.transform((body) => ({ kind: 'connect' as const, ...body }));
	const access = await authenticatePersonMint<z.infer<typeof bodySchema>>({
		request: {
			method: props.method,
			headers,
			client: cli ? 'cli' : 'web',
			organizationSegment: route.organizationSegment,
			readBody: props.readBody,
		},
		configuration,
		ports,
		bodySchema,
	});
	if (access.kind === 'refuse') return access;
	const issuance = decidePersonFleetIssuance(access.issuance);
	if (issuance.kind === 'refused') return refusalForClaims(issuance.reason);
	if (issuance.claims.organization_id !== access.organizationId)
		return personLinkMintRefusal(403, 'organization-refused');
	const { caller } = access;
	const iat = Math.floor(ports.clock.now() / 1000);
	const base = {
		iss: configuration.issuer,
		iat,
		jti: ports.ids.nextId(),
		organization_id: access.organizationId,
	};
	if (access.body.kind === 'connect') {
		const grant = mcpConnectGrantTokenClaimsSchema.safeParse({
			...base,
			aud: mcpConnectGrantAudience,
			token_profile: mcpConnectGrantProfile,
			exp: iat + mcpConnectGrantLifetimeSeconds,
			sub: caller.personId,
			sid: caller.sessionId,
			...(access.body.workspaceId === undefined ? {} : { workspace_id: access.body.workspaceId }),
		});
		return grant.success
			? { kind: 'connect', claims: grant.data }
			: personLinkMintRefusal(503, 'authorization-unavailable');
	}
	const identity = { kind: 'person', person_id: caller.personId } as const;
	const portal = mcpPortalCallerTokenClaimsSchema.safeParse({
		...base,
		aud: mcpPortalTokenAudience,
		token_profile: mcpPortalTokenProfile,
		exp: iat + Math.min(configuration.accessTokenSeconds, mcpPortalTokenMaxLifetimeSeconds),
		caller: identity,
		sub: mcpPortalSubject(identity),
		workspace_id: access.body.workspaceId,
	});
	return portal.success
		? { kind: 'portal', claims: portal.data }
		: personLinkMintRefusal(503, 'authorization-unavailable');
}
