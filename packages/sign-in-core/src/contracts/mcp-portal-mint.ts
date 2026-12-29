import { z } from 'zod';

export type McpMintRoute =
	| {
			readonly kind: 'portal';
			readonly organizationSegment: string;
			readonly workspaceSegment: string;
	  }
	| { readonly kind: 'connect'; readonly organizationSegment: string }
	| {
			readonly kind: 'machine-session';
			readonly organizationSegment: string;
			readonly workspaceSegment: string;
	  };
/** The mints a signed-in person or their CLI calls. */
export type PersonMcpMintRoute = Exclude<McpMintRoute, { kind: 'machine-session' }>;
/** The mint an enrolled machine calls for one of its sessions. */
export type McpSessionMintRoute = Extract<McpMintRoute, { kind: 'machine-session' }>;

export function mcpPortalTokenPath(props: {
	readonly organizationId: string;
	readonly workspaceId: string;
}): string {
	return `/api/fleet/organizations/${props.organizationId}/workspaces/${props.workspaceId}/mcp-token`;
}

export function mcpConnectGrantPath(organizationId: string): string {
	return `/api/fleet/organizations/${organizationId}/mcp-connect-grant`;
}

export function mcpSessionTokenPath(props: {
	readonly organizationId: string;
	readonly workspaceId: string;
}): string {
	return `/api/fleet/organizations/${props.organizationId}/workspaces/${props.workspaceId}/mcp-session-token`;
}
const mintPath =
	/^\/api\/fleet\/organizations\/([^/]+)\/(?:workspaces\/([^/]+)\/(mcp-token|mcp-session-token)|mcp-connect-grant)$/u;

export function matchMcpPortalMintPath(
	pathname: string,
): { readonly kind: 'mint'; readonly route: McpMintRoute } | null {
	const match = mintPath.exec(pathname);
	if (match?.[1] === undefined) return null;
	const [, organizationSegment, workspaceSegment, workspaceMint] = match;
	if (workspaceSegment === undefined)
		return { kind: 'mint', route: { kind: 'connect', organizationSegment } };
	return {
		kind: 'mint',
		route: {
			kind: workspaceMint === 'mcp-session-token' ? 'machine-session' : 'portal',
			organizationSegment,
			workspaceSegment,
		},
	};
}

/** The machine session mint alone: a deployment offers it only with machine login configured. */
export function matchMcpSessionMintPath(
	pathname: string,
): { readonly kind: 'mint'; readonly route: McpSessionMintRoute } | null {
	const route = matchMcpPortalMintPath(pathname)?.route;
	return route?.kind === 'machine-session' ? { kind: 'mint', route } : null;
}
export const mcpPortalTokenRequestSchema = z.strictObject({});
export const mcpConnectGrantRequestSchema = z.strictObject({ workspaceId: z.uuidv7().optional() });

/** Central compares IDs as text, so only the lowercase spelling it stores is accepted. */
export const canonicalUuid7Schema = z.uuidv7().lowercase();
export const mcpSessionTokenRequestSchema = z.strictObject({
	centralSessionId: canonicalUuid7Schema,
	routerRunId: canonicalUuid7Schema,
});

/** Every mint answer carries the signed exp as Unix seconds. */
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
