import { generateKeyPair, SignJWT } from 'jose';
import { expect, it } from 'vitest';

import { releaseMachineTokenResponse } from '#sign-in-core/better-auth/machine-token-release';
import type { ProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import {
	machineLoginConfigurationSchema,
	machineTokenResponseSchema,
} from '#sign-in-core/machine-login/machine-login-contracts';

const machineId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000b1');
const organizationId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000b2');
const enrollmentId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000b3');
const configuration = machineLoginConfigurationSchema.parse({
	routerClientId: '019a3dce-2000-7000-8000-0000000000b4',
	machineAudience: 'https://central.example.invalid/machine',
	linkUrlTemplate: 'https://central.example.invalid/v1/organizations/{organization_id}/link',
});
const issuer = 'https://sign-in.example.invalid';
const issuedAt = 1_800_000_000;
const grantExpiresAt = issuedAt + 30;

const granted: ProviderRequestState['machineToken'] = {
	kind: 'granted',
	clientId: enrollmentId,
	decidedAt: issuedAt,
	enrollmentId,
	grantExpiresAt,
	machineId,
	organizationId,
};

async function tokenResponse(claimsIssuedAt = issuedAt): Promise<Response> {
	const { privateKey } = await generateKeyPair('ML-DSA-65');
	const access = await new SignJWT({
		iss: issuer,
		sub: enrollmentId,
		aud: configuration.machineAudience,
		iat: claimsIssuedAt,
		exp: claimsIssuedAt + 3600,
		client_id: enrollmentId,
		azp: enrollmentId,
		principal: { kind: 'machine', machine_id: machineId, enrollment_id: enrollmentId },
		organization_id: organizationId,
		grant_expires_at: grantExpiresAt,
	})
		.setProtectedHeader({ alg: 'ML-DSA-65', typ: 'at+jwt' })
		.sign(privateKey);
	return Response.json(
		{
			access_token: access,
			refresh_token: 'synthetic-refresh',
			expires_in: 3600,
			expires_at: claimsIssuedAt + 3600,
			token_type: 'Bearer',
			scope: 'offline_access',
			machine_client_id: enrollmentId,
			id_token: 'unexpected-token',
			fleet_central: { receiver: machineId, relay: enrollmentId },
		},
		{
			headers: {
				'set-cookie': 'synthetic_session=fixture',
				authorization: 'Bearer fixture',
				dpop: 'fixture-proof',
			},
		},
	);
}

it('releases the machine credential only before the exact grant deadline', async (): Promise<void> => {
	const response = await tokenResponse();
	const releaseAt = (milliseconds: number): Promise<Response> =>
		releaseMachineTokenResponse({
			response,
			configuration,
			issuer,
			now: () => milliseconds,
			state: granted,
		});
	const prior = await releaseAt(grantExpiresAt * 1000 - 1);
	expect(prior.status).toBe(200);
	for (const credentialHeader of ['set-cookie', 'authorization', 'dpop'])
		expect(prior.headers.has(credentialHeader), credentialHeader).toBe(false);
	const projected: unknown = await prior.json();
	const native = machineTokenResponseSchema.parse(await response.json());
	expect(projected).toEqual({
		access_token: native.access_token,
		refresh_token: 'synthetic-refresh',
		expires_in: 3600,
		expires_at: issuedAt + 3600,
		token_type: 'Bearer',
		scope: 'offline_access',
		machine_client_id: enrollmentId,
	});
	const exact = await releaseAt(grantExpiresAt * 1000);
	expect(exact.status).toBe(503);
	expect(exact.headers.get('retry-after')).toBe('5');
	expect(await exact.json()).toEqual({ error: 'temporarily_unavailable' });
});

it('releases a credential with bounded skew in both the decision and the JWT', async (): Promise<void> => {
	const response = await releaseMachineTokenResponse({
		response: await tokenResponse(issuedAt + 1),
		configuration,
		issuer,
		now: () => issuedAt * 1000,
		state: { ...granted, decidedAt: issuedAt + 2 },
	});
	expect(response.status).toBe(200);
});

it.each([
	{ label: 'severe decision skew', state: { ...granted, decidedAt: issuedAt + 10 }, jwtOffset: 0 },
	{ label: 'severe JWT skew', state: granted, jwtOffset: 10 },
	{ label: 'missing decision', state: { kind: 'none' } as const, jwtOffset: 0 },
	{ label: 'wrong machine', state: { ...granted, machineId: enrollmentId }, jwtOffset: 0 },
])('returns a retry for $label', async ({ state, jwtOffset }): Promise<void> => {
	const response = await releaseMachineTokenResponse({
		response: await tokenResponse(issuedAt + jwtOffset),
		configuration,
		issuer,
		now: () => issuedAt * 1000,
		state,
	});
	expect(response.status).toBe(503);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('pragma')).toBe('no-cache');
	expect(response.headers.get('retry-after')).toBe('5');
	expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
});
