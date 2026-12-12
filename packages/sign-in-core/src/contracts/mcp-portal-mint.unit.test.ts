import { expect, it } from 'vitest';

import {
	matchMcpPortalMintPath,
	mcpPortalTokenPath,
	mcpConnectGrantPath,
	mcpPortalTokenRequestSchema,
	mcpConnectGrantRequestSchema,
} from '#sign-in-core/contracts/mcp-portal-mint';

it('separates the workspace token path from the organization grant path', () => {
	const organizationId = 'example',
		workspaceId = 'workspace';
	const portal = mcpPortalTokenPath({ organizationId, workspaceId });
	const grant = mcpConnectGrantPath(organizationId);
	expect(portal).toBe('/api/fleet/organizations/example/workspaces/workspace/mcp-token');
	expect(grant).toBe('/api/fleet/organizations/example/mcp-connect-grant');
	expect(matchMcpPortalMintPath(portal)?.route).toEqual({
		kind: 'portal',
		organizationSegment: organizationId,
		workspaceSegment: workspaceId,
	});
	expect(matchMcpPortalMintPath(grant)?.route).toEqual({
		kind: 'connect',
		organizationSegment: organizationId,
	});
	expect(matchMcpPortalMintPath(`${portal}/`)).toBeNull();
	expect(matchMcpPortalMintPath(`${grant}/extra`)).toBeNull();
});

it('accepts a workspace in the body only for connect grants', () => {
	const body = { workspaceId: '01940000-0000-7000-8000-000000000002' };
	expect(mcpPortalTokenRequestSchema.safeParse(body).success).toBe(false);
	expect(mcpConnectGrantRequestSchema.parse(body)).toEqual(body);
	expect(mcpConnectGrantRequestSchema.safeParse({ ...body, personId: 'other' }).success).toBe(
		false,
	);
});
