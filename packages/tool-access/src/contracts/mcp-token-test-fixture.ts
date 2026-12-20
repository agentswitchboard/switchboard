import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';

export const issuer = 'https://issuer.invalid';
export const organizationId = '01940000-0000-7000-8000-000000000001';
export const workspaceId = '01940000-0000-7000-8000-000000000002';
export const issuedAt = 1800000000;
export const baseClaims = {
	iss: issuer,
	iat: issuedAt,
	jti: '01940000-0000-7000-8000-000000000003',
	organization_id: organizationId,
};

export async function createMcpTestIssuer(): Promise<{
	readonly options: {
		issuer: string;
		jwksUrl: URL;
		now: () => number;
		jwksFetch: () => Promise<Response>;
	};
	readonly sign: (claims: JWTPayload, header?: { kid?: string; typ?: string }) => Promise<string>;
}> {
	const { publicKey, privateKey } = await generateKeyPair('ML-DSA-65');
	const key = {
		...(await exportJWK(publicKey)),
		kid: '01940000-0000-7000-8000-000000000004',
		alg: 'ML-DSA-65',
		use: 'sig',
	};
	return {
		options: {
			issuer,
			jwksUrl: new URL('/api/auth/jwks', issuer),
			now: () => issuedAt * 1000,
			jwksFetch: async () =>
				Response.json({ keys: [key], key_set_order: { restore_epoch: 0, generation: 1 } }),
		},
		sign: async (claims, header) =>
			new SignJWT(claims)
				.setProtectedHeader({
					alg: 'ML-DSA-65',
					typ: 'at+jwt',
					kid: '01940000-0000-7000-8000-000000000004',
					...header,
				})
				.sign(privateKey),
	};
}
