import { canonicalJson } from '#sign-in-core/contracts/canonical-json';
import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import {
	encodeSigningBytes,
	type SignInPqCrypto,
	type SigningBytes,
	type MlDsa65PrivateKeyHandle,
} from '#sign-in-core/signing-keys/pq-crypto-port';
import { bindSignInWebCrypto } from '#sign-in-core/signing-keys/webcrypto-signing';

export type PersonProofCrypto = Pick<SignInCrypto, 'subtle'> &
	Pick<
		SignInPqCrypto,
		'randomBytes' | 'importMlDsa65Seed' | 'deriveMlDsa65PublicKey' | 'signMlDsa65'
	>;

export function bindPersonProofCrypto(host: SignInCrypto): PersonProofCrypto {
	const subtle = host?.subtle;
	if (!subtle || !('getPublicKey' in subtle) || typeof subtle.getPublicKey !== 'function')
		throw new Error(
			'Switchboard Owner CLI requires Node.js >=24.7.0 with WebCrypto ML-DSA-65 support (subtle.getPublicKey).',
		);
	const signing = bindSignInWebCrypto({
		subtle,
		randomBytes: (size) => host.getRandomValues(new Uint8Array(size)),
		isBuffer: (value): value is ArrayBuffer => value instanceof ArrayBuffer,
	});
	return {
		subtle,
		randomBytes: (size) => signing.randomBytes(size),
		importMlDsa65Seed: (seed) => signing.importMlDsa65Seed(seed),
		deriveMlDsa65PublicKey: (key) => signing.deriveMlDsa65PublicKey(key),
		signMlDsa65: (key, data) => signing.signMlDsa65(key, data),
	};
}

export interface PersonProofKey {
	readonly privateKey: MlDsa65PrivateKeyHandle;
	readonly publicJwk: { readonly alg: 'ML-DSA-65'; readonly kty: 'AKP'; readonly pub: string };
}

export async function createPersonProofKey(crypto: PersonProofCrypto): Promise<PersonProofKey> {
	const seed = crypto.randomBytes(32);
	try {
		return await importPersonProofKeyFromSeedBytes(crypto, seed);
	} finally {
		seed.fill(0);
	}
}

/** The caller owns the seed and its lifetime. Only the non-extractable handle leaves here. */
export async function importPersonProofKeyFromSeedBytes(
	crypto: PersonProofCrypto,
	seedBytes: SigningBytes,
): Promise<PersonProofKey> {
	if (seedBytes.byteLength !== 32) throw new Error('Expected a 32-byte ML-DSA-65 seed');
	const privateKey = await crypto.importMlDsa65Seed(seedBytes);
	const pub = encodeSigningBytes(await crypto.deriveMlDsa65PublicKey(privateKey));
	return { privateKey, publicJwk: { alg: 'ML-DSA-65', kty: 'AKP', pub } };
}

export async function personProofKeyThumbprint(
	crypto: Pick<PersonProofCrypto, 'subtle'>,
	key: Pick<PersonProofKey, 'publicJwk'>,
): Promise<string> {
	const text = canonicalJson({ alg: 'ML-DSA-65', kty: 'AKP', pub: key.publicJwk.pub });
	return encodeSigningBytes(
		new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
	);
}

/** A DPoP proof (RFC 9449) for a token-endpoint `POST`: only the standard claims. */
export async function signTokenEndpointProof(
	crypto: PersonProofCrypto,
	props: {
		readonly key: PersonProofKey;
		/** The exact token endpoint URL the proof is sent to. */
		readonly htu: string;
		/** A fresh UUIDv7 for each proof. */
		readonly requestId: string;
		readonly issuedAtSeconds: number;
	},
): Promise<string> {
	const header = { typ: 'dpop+jwt', alg: 'ML-DSA-65', jwk: props.key.publicJwk };
	const claims = {
		jti: props.requestId,
		htm: 'POST',
		htu: props.htu,
		iat: props.issuedAtSeconds,
	};
	const signingInput = `${base64UrlJson(header)}.${base64UrlJson(claims)}`;
	const signature = await crypto.signMlDsa65(
		props.key.privateKey,
		new TextEncoder().encode(signingInput),
	);
	return `${signingInput}.${encodeSigningBytes(signature)}`;
}

function base64UrlJson(value: unknown): string {
	return encodeSigningBytes(new TextEncoder().encode(JSON.stringify(value)));
}
