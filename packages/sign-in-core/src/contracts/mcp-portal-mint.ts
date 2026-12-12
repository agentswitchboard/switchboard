import { z } from 'zod';

export type McpMintRoute =
	| {
			readonly kind: 'portal';
			readonly organizationSegment: string;
			readonly workspaceSegment: string;
	  }
	| { readonly kind: 'connect'; readonly organizationSegment: string };

export function mcpPortalTokenPath(props: {
	readonly organizationId: string;
	readonly workspaceId: string;
}): string {
	return `/api/fleet/organizations/${props.organizationId}/workspaces/${props.workspaceId}/mcp-token`;
}

export function mcpConnectGrantPath(organizationId: string): string {
	return `/api/fleet/organizations/${organizationId}/mcp-connect-grant`;
}
const mintPath =
	/^\/api\/fleet\/organizations\/([^/]+)\/(?:workspaces\/([^/]+)\/mcp-token|mcp-connect-grant)$/u;

export function matchMcpPortalMintPath(
	pathname: string,
): { readonly kind: 'mint'; readonly route: McpMintRoute } | null {
	const match = mintPath.exec(pathname);
	if (match?.[1] === undefined) return null;
	const [, organizationSegment, workspaceSegment] = match;
	return {
		kind: 'mint',
		route:
			workspaceSegment === undefined
				? { kind: 'connect', organizationSegment }
				: { kind: 'portal', organizationSegment, workspaceSegment },
	};
}
export const mcpPortalTokenRequestSchema = z.strictObject({});
export const mcpConnectGrantRequestSchema = z.strictObject({ workspaceId: z.uuidv7().optional() });

/** Both responses carry the signed exp as Unix seconds. */
export const mcpPortalTokenAnswerSchema = z.strictObject({
	token: z.string().min(1),
	expiresAt: z.int().positive(),
	portalUrl: z.url(),
});
export const mcpConnectGrantAnswerSchema = z.strictObject({
	grantToken: z.string().min(1),
	jti: z.uuidv7(),
	expiresAt: z.int().positive(),
});
