import { expect, it } from 'vitest';

import {
	matchMcpPortalMintPath,
	matchMcpSessionMintPath,
	mcpPortalTokenPath,
	mcpSessionTokenPath,
	mcpSessionTokenRequestSchema,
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

it('gives the machine session mint a path of its own beside the person mint', () => {
	const props = { organizationId: 'example', workspaceId: 'workspace' };
	const session = mcpSessionTokenPath(props);
	const route = {
		kind: 'machine-session',
		organizationSegment: 'example',
		workspaceSegment: 'workspace',
	};
	expect(session).toBe('/api/fleet/organizations/example/workspaces/workspace/mcp-session-token');
	expect(matchMcpPortalMintPath(session)).toEqual({ kind: 'mint', route });
	expect(matchMcpSessionMintPath(session)).toEqual({ kind: 'mint', route });
	for (const other of [
		mcpPortalTokenPath(props),
		mcpConnectGrantPath('example'),
		`${session}/`,
		`${session}/extra`,
		'/api/fleet/organizations/example/mcp-session-token',
	])
		expect(matchMcpSessionMintPath(other), other).toBeNull();
});

const sessionRequest = {
	centralSessionId: '01940000-0000-7000-8000-0000000000ab',
	routerRunId: '01940000-0000-7000-8000-0000000000cd',
};

it('accepts exactly one session and one router run, both canonical UUIDv7', () => {
	expect(mcpSessionTokenRequestSchema.parse(sessionRequest)).toEqual(sessionRequest);
});

it.each([
	['no router run', { centralSessionId: sessionRequest.centralSessionId }],
	['no session', { routerRunId: sessionRequest.routerRunId }],
	['a null router run', { ...sessionRequest, routerRunId: null }],
	[
		'an uppercase session',
		{ ...sessionRequest, centralSessionId: sessionRequest.centralSessionId.toUpperCase() },
	],
	[
		'an uppercase router run',
		{ ...sessionRequest, routerRunId: sessionRequest.routerRunId.toUpperCase() },
	],
	[
		'a UUIDv4 session',
		{ ...sessionRequest, centralSessionId: '01940000-0000-4000-8000-0000000000ab' },
	],
	['a claimed machine', { ...sessionRequest, machineId: sessionRequest.routerRunId }],
])('refuses %s', (_name, body) => {
	expect(mcpSessionTokenRequestSchema.safeParse(body).success).toBe(false);
});
