import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import type { PersonProofKey } from '#sign-in-core/person-link/person-proof-key';

/**
 * The DPoP proof (RFC 9449) a command-line client sends with its person-fleet token to sign-in's
 * CLI mint route: `POST` on that route's exact URL, bound to the token by `ath`. Sign-in
 * verifies it and keeps it; central sees only the short person-link token the mint answers.
 */
export interface PersonLinkTokenProofClaims {
	readonly jti: string;
	readonly htm: 'POST';
	readonly htu: string;
	readonly iat: number;
	readonly ath: string;
}

export async function signPersonLinkTokenProof(
	crypto: SignInCrypto,
	props: {
		readonly key: PersonProofKey;
		/** The exact CLI mint URL the proof is sent to. */
		readonly htu: string;
		/** A fresh UUIDv7 for each mint. */
		readonly jti: string;
		readonly issuedAtSeconds: number;
		readonly accessToken: string;
	},
): Promise<string> {
	const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: props.key.publicJwk };
	const claims = {
		jti: props.jti,
		htm: 'POST',
		htu: props.htu,
		iat: props.issuedAtSeconds,
		ath: base64UrlBytes(
			new Uint8Array(
				await crypto.subtle.digest('SHA-256', new TextEncoder().encode(props.accessToken)),
			),
		),
	} satisfies PersonLinkTokenProofClaims;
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
