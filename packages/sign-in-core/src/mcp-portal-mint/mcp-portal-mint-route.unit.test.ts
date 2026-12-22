import { expect, it, vi } from 'vitest';

import { epochMillisecondsSchema, uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { decideMcpPortalMint } from '#sign-in-core/mcp-portal-mint/mcp-portal-mint-route';
import { fleetPermissionPolicyDigest } from '#sign-in-core/organizations/fleet-permission-policy-digest';
import type { PersonLinkMintPorts } from '#sign-in-core/person-link/person-link-mint-route';
import { signPersonLinkTokenProof } from '#sign-in-core/person-link/person-link-token-proof';
import {
	bindPersonProofCrypto,
	createPersonProofKey,
} from '#sign-in-core/person-link/person-proof-key';
import { organizationIdSchema, personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-000000000001');
const workspaceId = '019a3dce-2000-7000-8000-000000000002';
const issuer = 'https://sign-in.example.invalid';
const caller = {
	personId: personIdSchema.parse('019a3dce-2000-7000-8000-000000000003'),
	sessionId: uuid7Schema.parse('019a3dce-2000-7000-8000-000000000004'),
};
const browser = { cookie: 'session=fixture', origin: issuer };
const proofCrypto = bindPersonProofCrypto(globalThis.crypto);
const proof = await signPersonLinkTokenProof(proofCrypto, {
	key: await createPersonProofKey(proofCrypto),
	htu:
		issuer +
		'/api/fleet/organizations/' +
		organizationId +
		'/workspaces/' +
		workspaceId +
		'/mcp-token',
	accessToken: 'person-fleet',
	jti: '019a3dce-2000-7000-8000-0000000000d1',
	issuedAtSeconds: 2_208_988_800,
});
const cli = { authorization: 'DPoP person-fleet', dpop: proof };

function request(inactive = false): Parameters<typeof decideMcpPortalMint>[0] {
	const ports: PersonLinkMintPorts = {
		clock: { now: () => epochMillisecondsSchema.parse(1800000000000) },
		ids: { nextId: () => uuid7Schema.parse('019a3dce-2000-7000-8000-000000000005') },
		authenticateBrowserSession: async () => ({ kind: 'authenticated', caller }),
		authenticateCliCredential: async () => ({ kind: 'authenticated', caller, organizationId }),
		permissionsForRole: () => [],
		readAuthorizationSnapshot: async () => ({
			kind: 'available',
			value: {
				sessionExpiresAt: epochMillisecondsSchema.parse(1800000600000),
				organizationId,
				confirmation: { kind: 'unconfirmed' },
				memberRole: 'member',
				subject: { id: workspaceId, revision: 1, state: inactive ? 'inactive' : 'active' },
				organizationFence: {
					revision: 1,
					state: 'active',
					permissionPolicyDigest: fleetPermissionPolicyDigest,
				},
			},
		}),
	};
	return {
		method: 'POST',
		headers: new Headers({ ...cli, 'content-type': 'application/json' }),
		route: { kind: 'portal', organizationSegment: organizationId, workspaceSegment: workspaceId },
		configuration: { issuer, accessTokenSeconds: 90 },
		ports,
		readBody: async () => ({ kind: 'json', value: {} }),
	};
}

it('locks CLI credentials to their signed organization before membership lookup', async () => {
	const input = request();
	const read = vi.fn(input.ports.readAuthorizationSnapshot);
	const decision = await decideMcpPortalMint({
		...input,
		route: { kind: 'portal', organizationSegment: workspaceId, workspaceSegment: workspaceId },
		ports: { ...input.ports, readAuthorizationSnapshot: read },
	});
	expect(decision).toEqual({ kind: 'refuse', status: 403, reason: 'organization-refused' });
	expect(read).not.toHaveBeenCalled();
});

it('uses the shorter deployment lifetime and the live person for a CLI mint', async () => {
	expect(await decideMcpPortalMint(request())).toMatchObject({
		kind: 'portal',
		claims: {
			sub: `person:${caller.personId}`,
			caller: { kind: 'person', person_id: caller.personId },
			workspace_id: workspaceId,
			iat: 1800000000,
			exp: 1800000090,
		},
	});
});

it('refuses inactive authorization and CLI grants', async () => {
	expect(await decideMcpPortalMint(request(true))).toMatchObject({ kind: 'refuse', status: 403 });
	expect(
		await decideMcpPortalMint({
			...request(),
			route: { kind: 'connect', organizationSegment: organizationId },
		}),
	).toMatchObject({ kind: 'refuse', status: 401 });
});

it.each([
	['ambiguous', { ...cli, ...browser }, 401],
	['foreign', { ...browser, origin: 'https://other.invalid' }, 403],
	['browser CLI', { ...cli, 'sec-fetch-mode': 'cors' }, 403],
] as const)('refuses %s before reading the body', async (_name, headers, status) => {
	const input = request();
	const readBody = vi.fn(input.readBody);
	expect(
		await decideMcpPortalMint({
			...input,
			headers: new Headers({ ...headers, 'content-type': 'application/json' }),
			readBody,
		}),
	).toMatchObject({ kind: 'refuse', status });
	expect(readBody).not.toHaveBeenCalled();
});

it('refuses a malformed workspace before using the CLI proof', async () => {
	const input = request();
	const authenticate = vi.fn(input.ports.authenticateCliCredential);
	const result = await decideMcpPortalMint({
		...input,
		route: { kind: 'portal', organizationSegment: organizationId, workspaceSegment: 'invalid' },
		ports: { ...input.ports, authenticateCliCredential: authenticate },
	});
	expect(result).toEqual({ kind: 'refuse', status: 400, reason: 'invalid-request' });
	expect(authenticate).not.toHaveBeenCalled();
});
