import { z } from 'zod';

import {
	createMcpSignatureCheck,
	mcpSignedClaims,
	mcpTokenIssuedAtSkewSeconds,
	mcpTokenType,
	type McpTokenVerification,
	type McpTokenVerifierOptions,
} from '#tool-access/contracts/mcp-signed-token';

export const mcpPortalTokenAudience = 'switchboard-mcp-portal';
export const mcpPortalTokenType = mcpTokenType;
export const mcpPortalTokenProfile = 'mcp-portal-caller';
export const mcpPortalTokenMaxLifetimeSeconds = 300;
export const mcpPortalTokenIssuedAtSkewSeconds = mcpTokenIssuedAtSkewSeconds;

export const mcpPortalCallerIdentitySchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('person'), person_id: z.string().min(1) }),
	z.strictObject({
		kind: z.literal('machine_session'),
		central_session_id: z.uuidv7(),
		machine_id: z.uuidv7(),
		router_run_id: z.uuidv7().optional(),
	}),
	z.strictObject({ kind: z.literal('workspace_bot'), bot_id: z.uuidv7() }),
]);

export type McpPortalCallerIdentity = z.infer<typeof mcpPortalCallerIdentitySchema>;

export function mcpPortalSubject(caller: McpPortalCallerIdentity): string {
	switch (caller.kind) {
		case 'person':
			return `person:${caller.person_id}`;
		case 'machine_session':
			return `machine_session:${caller.central_session_id}`;
		case 'workspace_bot':
			return `workspace_bot:${caller.bot_id}`;
		default:
			return caller satisfies never;
	}
}
export const mcpPortalCallerTokenClaimsSchema = z
	.strictObject({
		...mcpSignedClaims,
		aud: z.literal(mcpPortalTokenAudience),
		token_profile: z.literal(mcpPortalTokenProfile),
		sub: z.string(),
		workspace_id: z.uuidv7(),
		caller: mcpPortalCallerIdentitySchema,
	})
	.refine(
		(claims) =>
			claims.exp > claims.iat && claims.exp - claims.iat <= mcpPortalTokenMaxLifetimeSeconds,
	)
	.refine((claims) => claims.sub === mcpPortalSubject(claims.caller));

export type McpPortalCallerTokenClaims = z.infer<typeof mcpPortalCallerTokenClaimsSchema>;

export interface McpPortalCallerProof {
	readonly organizationId: string;
	readonly workspaceId: string;
	readonly caller: McpPortalCallerIdentity;
	readonly expiresAt: number;
}

export interface McpPortalCallerTokenVerifier {
	verify(
		token: string,
		expected: { readonly workspaceId: string },
	): Promise<McpTokenVerification<McpPortalCallerProof>>;
}

export function createMcpPortalCallerTokenVerifier(
	options: McpTokenVerifierOptions,
): McpPortalCallerTokenVerifier {
	const check = createMcpSignatureCheck(options, mcpPortalCallerTokenClaimsSchema);
	return {
		async verify(token, expected) {
			const result = await check(token);
			if (result.kind !== 'verified') return result;
			const claims = result.proof;
			if (claims.workspace_id !== expected.workspaceId)
				return { kind: 'refused', reason: 'wrong-workspace' };
			return {
				kind: 'verified',
				proof: {
					organizationId: claims.organization_id,
					workspaceId: claims.workspace_id,
					caller: claims.caller,
					expiresAt: claims.exp,
				},
			};
		},
	};
}
