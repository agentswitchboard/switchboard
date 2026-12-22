import type { PersonProofCrypto, PersonProofKey } from '#sign-in-core/person-link/person-proof-key';
import { encodeSigningBytes } from '#sign-in-core/signing-keys/pq-crypto-port';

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
	crypto: PersonProofCrypto,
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
	const header = { typ: 'dpop+jwt', alg: 'ML-DSA-65', jwk: props.key.publicJwk };
	const claims = {
		jti: props.jti,
		htm: 'POST',
		htu: props.htu,
		iat: props.issuedAtSeconds,
		ath: encodeSigningBytes(
			new Uint8Array(
				await crypto.subtle.digest('SHA-256', new TextEncoder().encode(props.accessToken)),
			),
		),
	} satisfies PersonLinkTokenProofClaims;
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
