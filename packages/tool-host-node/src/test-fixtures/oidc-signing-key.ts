import { generateKeyPairSync, sign, type webcrypto } from 'node:crypto';

type Algorithm = 'EdDSA' | 'RS256' | 'ES256';

export function oidcSigningKey(
	alg: Algorithm,
	options: { readonly rsaModulusLength?: number } = {},
): {
	readonly jwk: webcrypto.JsonWebKey & { kid: string; alg: Algorithm };
	issue(claims: unknown, header?: unknown): string;
} {
	const { publicKey, privateKey } =
		alg === 'EdDSA'
			? generateKeyPairSync('ed25519')
			: alg === 'RS256'
				? generateKeyPairSync('rsa', { modulusLength: options.rsaModulusLength ?? 2048 })
				: generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
	const kid = 'fixture-' + alg;
	return {
		jwk: { ...publicKey.export({ format: 'jwk' }), alg, kid },
		issue(claims, header = { alg, kid }) {
			const signingInput = [header, claims]
				.map((value) => Buffer.from(JSON.stringify(value)).toString('base64url'))
				.join('.');
			const signature = sign(alg === 'EdDSA' ? null : 'sha256', Buffer.from(signingInput), {
				key: privateKey,
				dsaEncoding: 'ieee-p1363',
			});
			return signingInput + '.' + signature.toString('base64url');
		},
	};
}
