import { z } from 'zod';

import {
	createMcpSignatureCheck,
	mcpSignedClaims,
	type McpTokenVerification,
	type McpTokenVerifierOptions,
} from '#tool-access/contracts/mcp-signed-token';

export const mcpConnectGrantAudience = 'switchboard-mcp-connect';
export const mcpConnectGrantProfile = 'mcp-connect-grant';
export const mcpConnectGrantLifetimeSeconds = 60;
export const mcpConnectGrantTokenClaimsSchema = z
	.strictObject({
		...mcpSignedClaims,
		aud: z.literal(mcpConnectGrantAudience),
		token_profile: z.literal(mcpConnectGrantProfile),
		sub: z.string().min(1),
		sid: z.uuidv7(),
		workspace_id: z.uuidv7().optional(),
	})
	.refine((claims) => claims.exp - claims.iat === mcpConnectGrantLifetimeSeconds);

export type McpConnectGrantTokenClaims = z.infer<typeof mcpConnectGrantTokenClaimsSchema>;
interface McpConnectScope {
	readonly organizationId: string;
	readonly workspaceId?: string;
}

export interface McpConnectGrantProof extends McpConnectScope {
	readonly personId: string;
	readonly sessionId: string;
	readonly jti: string;
	readonly expiresAt: number;
}

export interface McpConnectGrantTokenVerifier {
	verify(
		token: string,
		expected: McpConnectScope,
	): Promise<McpTokenVerification<McpConnectGrantProof>>;
}

/** The ceremony must consume the verified jti atomically when starting the connection. */

export function createMcpConnectGrantTokenVerifier(
	options: McpTokenVerifierOptions,
): McpConnectGrantTokenVerifier {
	const check = createMcpSignatureCheck(options, mcpConnectGrantTokenClaimsSchema);
	return {
		async verify(token, expected) {
			const result = await check(token);
			if (result.kind !== 'verified') return result;
			const claims = result.proof;
			if (claims.organization_id !== expected.organizationId)
				return { kind: 'refused', reason: 'wrong-organization' };
			if (claims.workspace_id !== expected.workspaceId)
				return { kind: 'refused', reason: 'wrong-workspace' };
			return {
				kind: 'verified',
				proof: {
					organizationId: claims.organization_id,
					...(claims.workspace_id === undefined ? {} : { workspaceId: claims.workspace_id }),
					personId: claims.sub,
					sessionId: claims.sid,
					jti: claims.jti,
					expiresAt: claims.exp,
				},
			};
		},
	};
}
