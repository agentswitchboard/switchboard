import { expect, it } from 'vitest';

import { startPortalFixture, workspaceId } from '#node-host/test-fixtures/mcp-portal-node';

import {
	baseClaims,
	createMcpTestIssuer,
	issuedAt,
	organizationId,
} from '../../../tool-access/src/contracts/mcp-token-test-fixture.js';

it('fails closed when the Node portal cannot reach its configured key service', async ({
	onTestFinished,
}) => {
	const { sign, options } = await createMcpTestIssuer();
	const token = await sign({
		...baseClaims,
		exp: issuedAt + 300,
		sub: 'person:alice',
		caller: { kind: 'person', person_id: 'alice' },
		workspace_id: workspaceId,
		aud: 'switchboard-mcp-portal',
		token_profile: 'mcp-portal-caller',
	});
	const { central, call, keyReads, upstream } = await startPortalFixture({
		issuer: options.issuer,
		orgId: organizationId,
		expiresAt: issuedAt + 300,
		nowMs: issuedAt * 1000,
		cleanup: onTestFinished,
		jwksFetch: async () => Response.error(),
	});
	const answer = await call(token, 'tools/list');
	expect(keyReads()).toBe(1);
	expect(answer).toContain('unauthenticated');
	expect(answer).not.toContain(token);
	expect(central.requests).toHaveLength(0);
	expect(upstream.requests).toHaveLength(0);
});
