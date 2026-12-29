import { verifyJwsAccessToken } from '@better-auth/core/oauth2';
import { decodeJwt } from 'jose';
import { z } from 'zod';

import {
	decideAndValidateMachineGrant,
	type MachineGrant,
} from '#sign-in-core/better-auth/machine-token-contributor';
import { observedJwksRead } from '#sign-in-core/better-auth/person-link-mint-edge';
import type { SignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import {
	mcpPortalTokenAnswerSchema,
	type McpSessionMintRoute,
} from '#sign-in-core/contracts/mcp-portal-mint';
import { trustedSignInClientAddressHeader } from '#sign-in-core/contracts/sign-in-client-address';
import type { SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import {
	runSignInTracedOperation,
	scrubSignInSpanRoute,
	type SignInTracer,
} from '#sign-in-core/contracts/sign-in-tracing';
import type { MachineLoginDecisions } from '#sign-in-core/machine-login/machine-login-contracts';
import { mcpSessionMintRefusalResponse } from '#sign-in-core/mcp-portal-mint/mcp-session-mint-refusal';
import {
	decideMcpSessionMint,
	type McpSessionMintPorts,
} from '#sign-in-core/mcp-portal-mint/mcp-session-mint-route';
import { readPersonLinkMintBody } from '#sign-in-core/person-link/person-link-mint-body';
import { requestLimitAddressKey } from '#sign-in-core/request-limits/request-limit-policy';
import { chargeRequestLimit } from '#sign-in-core/request-limits/sign-in-request-admission';
import { privateResponseHeaders } from '#sign-in-core/response-release/private-response';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';

const publishedJwksSchema = z.object({ keys: z.array(z.looseObject({ kty: z.string() })) });

interface McpSessionMintEdge {
	readonly request: Request;
	readonly route: McpSessionMintRoute;
	readonly configuration: SignInConfiguration;
	readonly machineAudience: string;
	/** Already behind the organization's fleet-call guard, as a machine token refresh is. */
	readonly decisions: MachineLoginDecisions;
	readonly platform: SignInPlatform;
	readonly openDatabase: SignInDatabaseFactory;
	readonly provider: SignInProvider;
	readonly tracer: SignInTracer;
}

export async function respondToMcpSessionMint(props: McpSessionMintEdge): Promise<Response> {
	const spanAttributes = { 'url.route': scrubSignInSpanRoute(new URL(props.request.url).pathname) };
	return runSignInTracedOperation(
		async () => mintMcpSessionToken(props),
		(run) => props.tracer.withSpan('sign-in.mcp-session-mint', spanAttributes, run),
	);
}

async function mintMcpSessionToken(props: McpSessionMintEdge): Promise<Response> {
	const { request, configuration, provider } = props;
	const decision = await decideMcpSessionMint({
		method: request.method,
		headers: request.headers,
		route: props.route,
		readBody: async () => readPersonLinkMintBody(request),
		configuration,
		machineAudience: props.machineAudience,
		ports: createMcpSessionMintPorts(props),
	});
	if (decision.kind === 'refuse') return mcpSessionMintRefusalResponse(decision);
	const { claims } = decision;
	let token: string;
	try {
		({ token } = await provider.api.signMcpPortalCallerToken({ body: claims }));
	} catch {
		return mcpSessionMintRefusalResponse({ kind: 'refuse', reason: 'signing-unavailable' });
	}
	return Response.json(
		mcpPortalTokenAnswerSchema.parse({
			token,
			expiresAt: claims.exp,
			portalUrl: `${configuration.toolPortalOrigin}/workspaces/${claims.workspace_id}/mcp`,
		}),
		{ headers: privateResponseHeaders },
	);
}

function createMcpSessionMintPorts(props: McpSessionMintEdge): McpSessionMintPorts {
	const { request, configuration, platform, provider, decisions, openDatabase } = props;
	return {
		clock: platform.clock,
		ids: platform.ids,
		async verifyMachineToken(accessToken) {
			// A key read the store cannot answer is sign-in unavailable, never a refused machine.
			const jwks = observedJwksRead(async () =>
				publishedJwksSchema.parse(await provider.api.getJwks()),
			);
			try {
				await verifyJwsAccessToken(accessToken, {
					jwksFetch: jwks.read,
					verifyOptions: {
						issuer: configuration.issuer,
						audience: props.machineAudience,
						typ: 'at+jwt',
						algorithms: ['EdDSA'],
						currentDate: new Date(platform.clock.now()),
					},
				});
				// The verifier answers with `client_id` overwritten by `azp`; the decision compares both
				// with the enrollment, so it gets the payload as it was signed.
				return { kind: 'verified', payload: decodeJwt(accessToken) };
			} catch {
				return jwks.startedWithoutAnswer() ? { kind: 'unavailable' } : { kind: 'refused' };
			}
		},
		chargeRequestLimit: async (subject) =>
			chargeRequestLimit({
				platform,
				requestClass: 'mcp-session-token',
				address: requestLimitAddressKey(
					subject.kind === 'enrollment'
						? subject.enrollmentId
						: request.headers.get(trustedSignInClientAddressHeader),
				),
			}),
		async decideEnrollment(family) {
			const central = { refused: false };
			let grant: MachineGrant;
			try {
				grant = await decideAndValidateMachineGrant({
					login: { decisions, openDatabase, platform },
					family,
					onRefused: async () => {
						central.refused = true;
					},
				});
			} catch {
				return { kind: central.refused ? 'refused' : 'unavailable' };
			}
			const { machineId, decidedAt, grantExpiresAt } = grant.state;
			return { kind: 'granted', machineId, decidedAt, grantExpiresAt };
		},
	};
}
