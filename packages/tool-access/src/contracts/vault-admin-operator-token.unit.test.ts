import { describe, expect, it, vi } from 'vitest';

import {
	baseClaims,
	createMcpTestIssuer,
	issuedAt,
	organizationId,
	workspaceId,
} from '#tool-access/contracts/mcp-token-test-fixture';
import { createVaultAdminOperatorTokenVerifier } from '#tool-access/contracts/vault-admin-operator-token';

const audience = 'https://operator.invalid';
const personId = '01940000-0000-7000-8000-000000000a04';
const claims = {
	...baseClaims,
	sub: personId,
	aud: audience,
	exp: issuedAt + 300,
	token_profile: 'vault-admin-operator',
	vault_action: 'rotate',
	second_factor_method: 'passkey',
	second_factor_at: issuedAt,
};
const scope = { action: 'rotate', organizationId } as const;
const policy = { audience, allowedPersonIds: [personId] };

describe('operator key-lifecycle authorization', () => {
	it.each(['initialize', 'rotate', 'sweep', 'retire'] as const)(
		'checks the passkey and exact scope for %s',
		async (action) => {
			const { options, sign } = await createMcpTestIssuer();
			const verifier = createVaultAdminOperatorTokenVerifier({ ...options, ...policy });
			await Promise.all(
				[issuedAt - 300, issuedAt + 5].map(async (secondFactorAt) => {
					const token = await sign({
						...claims,
						vault_action: action,
						second_factor_at: secondFactorAt,
					});
					expect(await verifier.verify(token, { action, organizationId })).toEqual({
						kind: 'verified',
						proof: {
							personId,
							organizationId,
							action,
							issuedAt,
							expiresAt: claims.exp,
							jti: claims.jti,
							secondFactorAt,
						},
					});
				}),
			);
			await Promise.all(
				[
					{ second_factor_method: 'totp' },
					{ second_factor_method: undefined },
					{ second_factor_at: undefined },
				].map(async (change) => {
					expect(
						await verifier.verify(await sign({ ...claims, vault_action: action, ...change }), {
							action,
							organizationId,
						}),
					).toEqual({ kind: 'refused', reason: 'invalid-claims' });
				}),
			);
		},
	);
	it('permits inspection and root checks without a passkey and keeps their scopes separate', async () => {
		const { options, sign } = await createMcpTestIssuer();
		const verifier = createVaultAdminOperatorTokenVerifier({
			...options,
			audience,
			allowedPersonIds: new Set([personId]),
		});
		const read = { ...claims, second_factor_method: undefined, second_factor_at: undefined };
		expect(
			await verifier.verify(await sign({ ...read, vault_action: 'inspect' }), {
				action: 'inspect',
				organizationId,
			}),
		).toMatchObject({ kind: 'verified', proof: { organizationId, secondFactorAt: null } });
		await Promise.all(
			[null, undefined].map(async (id) => {
				expect(
					await verifier.verify(
						await sign({ ...read, vault_action: 'can_retire_root', organization_id: id }),
						{ action: 'can_retire_root' },
					),
				).toMatchObject({
					kind: 'verified',
					proof: { organizationId: null, secondFactorAt: null },
				});
			}),
		);
	});
	it.each([
		[{ second_factor_at: issuedAt - 301 }, 'step-up-expired'],
		[{ second_factor_at: issuedAt - 3600 }, 'step-up-expired'],
		[{ iat: issuedAt + 1, second_factor_at: issuedAt + 6 }, 'step-up-in-future'],
		[{ second_factor_at: issuedAt + 6 }, 'invalid-claims'],
		[{ iat: issuedAt - 6, exp: issuedAt + 1 }, 'invalid-claims'],
		[{ iss: 'http://issuer.invalid' }, 'invalid-claims'],
		[{ aud: 'http://operator.invalid' }, 'invalid-claims'],
		[{ aud: Array.of(audience) }, 'invalid-claims'],
		[{ aud: 'https://other.invalid' }, 'wrong-audience'],
		[{ iss: 'https://other.invalid' }, 'wrong-issuer'],
		[{ organization_id: null }, 'invalid-claims'],
		[{ organization_id: workspaceId }, 'wrong-organization'],
		[{ vault_action: 'can_retire_root' }, 'invalid-claims'],
		[{ vault_action: 'inspect' }, 'wrong-action'],
		[{ sub: workspaceId }, 'not-authorized-operator'],
		[{ jti: 'invalid' }, 'invalid-claims'],
		[{ sub: 'invalid' }, 'invalid-claims'],
		[{ extra: true }, 'invalid-claims'],
		[{ token_profile: 'mcp-portal-caller' }, 'invalid-claims'],
		[{ exp: issuedAt + 301 }, 'invalid-claims'],
		[{ exp: issuedAt }, 'invalid-claims'],
		[{ iat: issuedAt + 6 }, 'issued-in-future'],
		[{ iat: issuedAt - 1, exp: issuedAt }, 'expired'],
	] as const)('refuses signed %j with %s', async (change, reason) => {
		const { options, sign } = await createMcpTestIssuer();
		const verifier = createVaultAdminOperatorTokenVerifier({ ...options, ...policy });
		expect(await verifier.verify(await sign({ ...claims, ...change }), scope)).toEqual({
			kind: 'refused',
			reason,
		});
	});
	it('fails closed on invalid issuer, audience or allowlist', async () => {
		const { options } = await createMcpTestIssuer();
		for (const change of [
			{ issuer: 'http://issuer.invalid' },
			{ audience: 'http://operator.invalid' },
			{ allowedPersonIds: [] },
			{ allowedPersonIds: [personId.toUpperCase()] },
			{ allowedPersonIds: new Set(['invalid']) },
		]) {
			expect(() =>
				createVaultAdminOperatorTokenVerifier({ ...options, ...policy, ...change }),
			).toThrow();
		}
	});
	it('rejects foreign token types before key discovery', async () => {
		const { options, sign } = await createMcpTestIssuer();
		const jwksFetch = vi.fn(options.jwksFetch);
		const verifier = createVaultAdminOperatorTokenVerifier({ ...options, ...policy, jwksFetch });
		const headers = ['none', 'RS256'].map(
			(alg: string): string =>
				btoa(JSON.stringify({ alg, typ: 'at+jwt' })).replaceAll('=', '') + '.e30.AA',
		);
		await Promise.all(
			[...headers, 'pcv2.payload.iv.tag', await sign(claims, { typ: 'JWT' })].map(async (token) => {
				expect(await verifier.verify(token, scope)).toEqual({
					kind: 'refused',
					reason: 'wrong-token-type',
				});
			}),
		);
		expect(jwksFetch).not.toHaveBeenCalled();
	});
	it('distinguishes bad signatures and unknown key ids from offline discovery', async () => {
		const { options, sign } = await createMcpTestIssuer();
		const other = await createMcpTestIssuer();
		const verifier = createVaultAdminOperatorTokenVerifier({ ...options, ...policy });
		await Promise.all(
			[await other.sign(claims), await sign(claims, { kid: 'unknown' })].map(async (token) => {
				expect(await verifier.verify(token, scope)).toEqual({
					kind: 'refused',
					reason: 'bad-signature',
				});
			}),
		);
		const offline = createVaultAdminOperatorTokenVerifier({
			...options,
			...policy,
			jwksFetch: async () => Response.error(),
		});
		expect(await offline.verify(await sign(claims), scope)).toEqual({
			kind: 'unavailable',
			reason: 'keys-unreachable',
		});
	});
});
