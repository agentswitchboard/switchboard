import { expect, it } from 'vitest';

import { createMcpConnectGrantTokenVerifier } from '#tool-access/contracts/mcp-connect-grant-token';
import {
	baseClaims,
	createMcpTestIssuer,
	issuedAt,
	organizationId,
	workspaceId,
} from '#tool-access/contracts/mcp-token-test-fixture';

const claims = {
	...baseClaims,
	exp: issuedAt + 60,
	sub: 'alice',
	sid: '01940000-0000-7000-8000-000000000004',
	aud: 'switchboard-mcp-connect',
	token_profile: 'mcp-connect-grant',
};

it('binds grants to their exact organization and optional workspace', async () => {
	const { sign, options } = await createMcpTestIssuer();
	const verifier = createMcpConnectGrantTokenVerifier(options);
	const org = await sign(claims);
	const scoped = await sign({ ...claims, workspace_id: workspaceId });
	expect(await verifier.verify(org, { organizationId })).toMatchObject({
		kind: 'verified',
		proof: {
			personId: 'alice',
			sessionId: claims.sid,
			jti: claims.jti,
			expiresAt: claims.exp,
			organizationId,
		},
	});
	expect(await verifier.verify(scoped, { organizationId, workspaceId })).toMatchObject({
		kind: 'verified',
		proof: { workspaceId },
	});
	expect((await verifier.verify(org, { organizationId: workspaceId })).kind).toBe('refused');
	expect((await verifier.verify(org, { organizationId, workspaceId })).kind).toBe('refused');
	expect((await verifier.verify(scoped, { organizationId })).kind).toBe('refused');
});

it.each([
	{ exp: issuedAt + 59 },
	{ exp: issuedAt + 61 },
	{ iat: issuedAt - 60, exp: issuedAt },
	{ iat: issuedAt + 6, exp: issuedAt + 66 },
	{ aud: [claims.aud] },
	{ aud: 'switchboard-mcp-portal' },
	{ token_profile: 'other' },
	{ sid: 'bad' },
	{ extra: true },
])('refuses grant %j', async (change) => {
	const { sign, options } = await createMcpTestIssuer();
	expect(
		(
			await createMcpConnectGrantTokenVerifier(options).verify(
				await sign({ ...claims, ...change }),
				{ organizationId },
			)
		).kind,
	).toBe('refused');
});
