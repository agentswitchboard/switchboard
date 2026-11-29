import { canonicalJson } from '#sign-in-core/contracts/canonical-json';
import type {
	SignInCrypto,
	SignInEcPrivateJwk,
	SignInExportedJwk,
} from '#sign-in-core/contracts/sign-in-platform';

/**
 * The ES256 key a person's command-line client holds for its DPoP-bound person-fleet token
 * (RFC 9449): it signs the token endpoint's proofs and each CLI person-link mint's proof (a POST
 * to `/ws/cli-token`, which accepts ES256 only). The private half is non-extractable unless the
 * CLI's Keychain custody asks otherwise, so it cannot be logged, stored or returned.
 */
export interface PersonProofKey {
	readonly privateKey: CryptoKey;
	readonly publicJwk: {
		readonly kty: 'EC';
		readonly crv: 'P-256';
		readonly x: string;
		readonly y: string;
	};
}

/** An ES256 private key as JWK: only for the CLI's Keychain item. */
export type PersonProofPrivateJwk = SignInEcPrivateJwk;

function publicJwk(exported: SignInExportedJwk): PersonProofKey['publicJwk'] {
	if (
		exported.kty !== 'EC' ||
		exported.crv !== 'P-256' ||
		exported.x === undefined ||
		exported.y === undefined
	)
		throw new Error('Unexpected proof key shape');
	return { kty: 'EC', crv: 'P-256', x: exported.x, y: exported.y };
}

/**
 * A fresh ES256 key. Non-extractable by default (the CLI when it holds the key in memory only);
 * `extractable` only for the CLI's macOS Keychain custody (t15b), whose accepted cost is that
 * the private JWK then lives in the Keychain item.
 */
export async function createPersonProofKey(
	crypto: SignInCrypto,
	options: { readonly extractable?: boolean } = {},
): Promise<PersonProofKey> {
	const pair = await crypto.subtle.generateKey(
		{ name: 'ECDSA', namedCurve: 'P-256' },
		options.extractable === true,
		['sign', 'verify'],
	);
	return {
		privateKey: pair.privateKey,
		publicJwk: publicJwk(await crypto.subtle.exportKey('jwk', pair.publicKey)),
	};
}

/** The private JWK of an extractable key, for the Keychain item only. */
export async function exportPersonProofPrivateJwk(
	crypto: SignInCrypto,
	key: PersonProofKey,
): Promise<PersonProofPrivateJwk> {
	const exported = await crypto.subtle.exportKey('jwk', key.privateKey);
	if (exported.d === undefined) throw new Error('Proof key has no private part');
	return { ...publicJwk(exported), d: exported.d };
}

/**
 * A stored private JWK back as a signing key. Non-extractable unless `extractable`: the CLI's
 * Keychain store must be able to save this same key again with its rotated refresh credential.
 */
export async function importPersonProofKey(
	crypto: SignInCrypto,
	privateJwk: PersonProofPrivateJwk,
	options: { readonly extractable?: boolean } = {},
): Promise<PersonProofKey> {
	const privateKey = await crypto.subtle.importKey(
		'jwk',
		{ ...privateJwk },
		{ name: 'ECDSA', namedCurve: 'P-256' },
		options.extractable === true,
		['sign'],
	);
	return { privateKey, publicJwk: publicJwk(privateJwk) };
}

/** RFC 7638 thumbprint: the required members in lexicographic order, SHA-256, base64url. */
export async function personProofKeyThumbprint(
	crypto: SignInCrypto,
	key: PersonProofKey,
): Promise<string> {
	const { crv, kty, x, y } = key.publicJwk;
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(canonicalJson({ crv, kty, x, y })),
	);
	return base64UrlBytes(new Uint8Array(digest));
}

/** A DPoP proof (RFC 9449) for a token-endpoint `POST`: only the standard claims. */
export async function signTokenEndpointProof(
	crypto: SignInCrypto,
	props: {
		readonly key: PersonProofKey;
		/** The exact token endpoint URL the proof is sent to. */
		readonly htu: string;
		/** A fresh UUIDv7 for each proof. */
		readonly requestId: string;
		readonly issuedAtSeconds: number;
	},
): Promise<string> {
	const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: props.key.publicJwk };
	const claims = {
		jti: props.requestId,
		htm: 'POST',
		htu: props.htu,
		iat: props.issuedAtSeconds,
	};
	const signingInput = `${base64UrlJson(header)}.${base64UrlJson(claims)}`;
	// WebCrypto ECDSA returns IEEE P1363 r||s, which is exactly the JWS ES256 encoding.
	const signature = await crypto.subtle.sign(
		{ name: 'ECDSA', hash: 'SHA-256' },
		props.key.privateKey,
		new TextEncoder().encode(signingInput),
	);
	return `${signingInput}.${base64UrlBytes(new Uint8Array(signature))}`;
}

function base64UrlJson(value: unknown): string {
	return base64UrlBytes(new TextEncoder().encode(JSON.stringify(value)));
}

function base64UrlBytes(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}
