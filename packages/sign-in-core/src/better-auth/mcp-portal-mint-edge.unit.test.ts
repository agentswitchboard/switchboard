import { expect, it, vi } from 'vitest';

import { sendGuardedMcpMint } from '#sign-in-core/better-auth/mcp-portal-mint-edge';
import type { RunOrganizationFleetCall } from '#sign-in-core/organizations/organization-fleet-call';

const decision = {
	kind: 'connect',
	claims: {
		iss: 'https://issuer.invalid',
		aud: 'switchboard-mcp-connect',
		sub: 'alice',
		sid: '01940000-0000-7000-8000-000000000002',
		token_profile: 'mcp-connect-grant',
		iat: 1800000000,
		exp: 1800000060,
		organization_id: '01940000-0000-7000-8000-000000000001',
		jti: '01940000-0000-7000-8000-000000000003',
	},
} as const;
const toolPortalOrigin = 'https://portal.invalid';

it('does not sign a grant while the organization guard holds the call', async () => {
	const sign = vi.fn(async () => ({ token: 'unused' }));
	const response = await sendGuardedMcpMint({
		decision,
		toolPortalOrigin,
		sign,
		runFleetCall: async () => ({
			kind: 'held',
			recovery: { kind: 'not-needed' },
			readiness: {
				kind: 'unavailable',
				renewal: { kind: 'not-ready' },
				revisions: { kind: 'not-attempted' },
			},
		}),
	});
	expect(response.status).toBe(503);
	expect(await response.json()).toEqual({ error: 'central-link-unavailable' });
	expect(sign).not.toHaveBeenCalled();
});

it('keeps signing faults private after the guard admits the organization', async () => {
	const runFleetCall: RunOrganizationFleetCall = async (call) => {
		expect(call.organizationId).toBe(decision.claims.organization_id);
		return {
			kind: 'sent',
			answer: await call.send({ kind: 'first' }),
			recovery: { kind: 'not-needed' },
		};
	};
	const response = await sendGuardedMcpMint({
		decision,
		toolPortalOrigin,
		runFleetCall,
		sign: async () => {
			throw new Error('internal');
		},
	});
	expect(response.status).toBe(503);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(await response.json()).toEqual({ error: 'signing-unavailable' });
});
