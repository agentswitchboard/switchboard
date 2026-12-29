import {
	createPersonMintPorts,
	personLinkMintRefusalResponse,
	type PersonMintEdge,
} from '#sign-in-core/better-auth/person-link-mint-edge';
import {
	mcpConnectGrantAnswerSchema,
	mcpPortalTokenAnswerSchema,
	type PersonMcpMintRoute,
} from '#sign-in-core/contracts/mcp-portal-mint';
import {
	decideMcpPortalMint,
	type McpMintDecision,
} from '#sign-in-core/mcp-portal-mint/mcp-portal-mint-route';
import type { RunOrganizationFleetCall } from '#sign-in-core/organizations/organization-fleet-call';
import { readPersonLinkMintBody } from '#sign-in-core/person-link/person-link-mint-body';
import {
	personLinkMintRefusal,
	type PersonLinkSigning,
} from '#sign-in-core/person-link/person-link-mint-route';
import { privateResponseHeaders } from '#sign-in-core/response-release/private-response';

type AuthorizedMint = Exclude<McpMintDecision, { kind: 'refuse' }>;

export async function sendGuardedMcpMint(props: {
	readonly decision: McpMintDecision;
	readonly runFleetCall: RunOrganizationFleetCall;
	readonly sign: (mint: AuthorizedMint) => Promise<{ readonly token: string }>;
	readonly toolPortalOrigin: string;
}): Promise<Response> {
	const { decision } = props;
	if (decision.kind === 'refuse') return personLinkMintRefusalResponse(decision);
	const run = await props.runFleetCall<PersonLinkSigning>({
		organizationId: decision.claims.organization_id,
		async send() {
			try {
				const signed = await props.sign(decision);
				return { kind: 'signed', token: signed.token };
			} catch {
				return { kind: 'unavailable' };
			}
		},
		answeredUnavailable: () => false,
		atDeadline: { kind: 'unavailable' },
	});
	if (run.kind === 'held')
		return personLinkMintRefusalResponse(personLinkMintRefusal(503, 'central-link-unavailable'));
	if (run.answer.kind === 'unavailable')
		return personLinkMintRefusalResponse(personLinkMintRefusal(503, 'signing-unavailable'));
	const token = run.answer.token;
	const expiresAt = decision.claims.exp;
	const body =
		decision.kind === 'portal'
			? mcpPortalTokenAnswerSchema.parse({
					token,
					expiresAt,
					portalUrl: `${props.toolPortalOrigin}/workspaces/${decision.claims.workspace_id}/mcp`,
				})
			: mcpConnectGrantAnswerSchema.parse({
					grantToken: token,
					expiresAt,
					jti: decision.claims.jti,
				});
	return Response.json(body, { headers: privateResponseHeaders });
}

export async function respondToMcpPortalMint(
	props: PersonMintEdge & { readonly route: PersonMcpMintRoute },
): Promise<Response> {
	const { request, configuration, provider } = props;
	const decision = await decideMcpPortalMint({
		method: request.method,
		headers: request.headers,
		route: props.route,
		configuration,
		ports: createPersonMintPorts(props),
		readBody: () => readPersonLinkMintBody(request),
	});
	return sendGuardedMcpMint({
		decision,
		runFleetCall: props.runFleetCall,
		toolPortalOrigin: configuration.toolPortalOrigin,
		sign: async (mint) =>
			mint.kind === 'portal'
				? provider.api.signMcpPortalCallerToken({ body: mint.claims })
				: provider.api.signMcpConnectGrantToken({ body: mint.claims }),
	});
}
