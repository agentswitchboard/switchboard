import { describe, expect, it, vi } from 'vitest';

import { createMcpPortalCallerTokenVerifier } from '#tool-access/contracts/mcp-portal-caller-token';
import {
	baseClaims,
	createMcpTestIssuer,
	issuedAt,
	organizationId,
	workspaceId,
} from '#tool-access/contracts/mcp-token-test-fixture';

const caller = { kind: 'person', person_id: 'alice' };
const claims = {
	...baseClaims,
	exp: issuedAt + 300,
	sub: 'person:alice',
	caller,
	workspace_id: workspaceId,
	aud: 'switchboard-mcp-portal',
	token_profile: 'mcp-portal-caller',
};

describe('MCP portal caller proof', () => {
	it.each([
		[caller, 'person:alice'],
		[
			{
				kind: 'machine_session',
				central_session_id: baseClaims.jti,
				machine_id: organizationId,
				router_run_id: workspaceId,
			},
			`machine_session:${baseClaims.jti}`,
		],
		[{ kind: 'workspace_bot', bot_id: organizationId }, `workspace_bot:${organizationId}`],
	] as const)('verifies and reuses %j', async (identity, sub) => {
		const { sign, options } = await createMcpTestIssuer();
		const token = await sign({ ...claims, caller: identity, sub });
		const verifier = createMcpPortalCallerTokenVerifier(options);
		const expected = {
			kind: 'verified',
			proof: { organizationId, workspaceId, caller: identity, expiresAt: claims.exp },
		};
		expect(await verifier.verify(token, { workspaceId })).toEqual(expected);
		expect(await verifier.verify(token, { workspaceId })).toEqual(expected);
	});
	it.each([
		{ iss: 'https://other.invalid' },
		{ aud: 'other' },
		{ aud: [claims.aud] },
		{ token_profile: 'person-fleet' },
		{ iat: issuedAt - 1, exp: issuedAt },
		{ iat: issuedAt + 6 },
		{ exp: issuedAt + 301 },
		{ exp: issuedAt },
		{ sub: 'person:bob' },
		{ caller: { ...caller, bot_id: workspaceId } },
		{ extra: 1 },
		{ jti: 'invalid' },
	])('rejects signed %j', async (change) => {
		const { sign, options } = await createMcpTestIssuer();
		expect(
			(
				await createMcpPortalCallerTokenVerifier(options).verify(
					await sign({ ...claims, ...change }),
					{ workspaceId },
				)
			).kind,
		).toBe('refused');
	});
	it('rejects the wrong workspace', async () => {
		const { sign, options } = await createMcpTestIssuer();
		expect(
			await createMcpPortalCallerTokenVerifier(options).verify(await sign(claims), {
				workspaceId: organizationId,
			}),
		).toEqual({ kind: 'refused', reason: 'wrong-workspace' });
	});
	it('rejects poll capabilities and other types before key discovery', async () => {
		const { sign, options } = await createMcpTestIssuer();
		const jwksFetch = vi.fn(options.jwksFetch);
		const verifier = createMcpPortalCallerTokenVerifier({ ...options, jwksFetch });
		expect((await verifier.verify('pcv2.payload.iv.tag', { workspaceId })).kind).toBe('refused');
		expect((await verifier.verify(await sign(claims, { typ: 'JWT' }), { workspaceId })).kind).toBe(
			'refused',
		);
		expect(jwksFetch).not.toHaveBeenCalled();
	});
	it('distinguishes signature and kid refusal from unavailable keys', async () => {
		const { sign, options } = await createMcpTestIssuer();
		const other = await createMcpTestIssuer();
		const verifier = createMcpPortalCallerTokenVerifier(options);
		expect((await verifier.verify(await other.sign(claims), { workspaceId })).kind).toBe('refused');
		expect(
			(await verifier.verify(await sign(claims, { kid: 'absent' }), { workspaceId })).kind,
		).toBe('refused');
		const offline = createMcpPortalCallerTokenVerifier({
			...options,
			jwksFetch: async () => Response.error(),
		});
		expect(await offline.verify(await sign(claims), { workspaceId })).toEqual({
			kind: 'unavailable',
			reason: 'keys-unreachable',
		});
	});
});

it.each(['EdDSA', 'RS256', 'ES256', 'none'])('refuses %s before JWKS', async (alg) => {
	const { options } = await createMcpTestIssuer();
	const jwksFetch = vi.fn(options.jwksFetch);
	const token = `${btoa(JSON.stringify({ typ: 'at+jwt', alg })).replaceAll('=', '')}.e30.AA`;
	const rejectedHeader = await createMcpPortalCallerTokenVerifier({
		...options,
		jwksFetch,
	}).verify(token, { workspaceId });
	expect(rejectedHeader).toEqual({ kind: 'refused', reason: 'wrong-token-type' });
	expect(jwksFetch).not.toHaveBeenCalled();
});
