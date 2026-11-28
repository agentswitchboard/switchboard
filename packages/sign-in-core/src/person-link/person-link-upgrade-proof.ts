import type { FleetAdminProofKey } from '#sign-in-core/central-link/fleet-admin-proof';
import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';

/**
 * The DPoP proof (RFC 9449) a command-line client sends with its person-fleet token when it
 * opens the C8 person link: `GET` on the route's own URL, bound to the token by `ath`. Sign-in
 * verifies it and never forwards it; central sees only the short person-link token.
 */
export interface PersonLinkUpgradeProofClaims {
	readonly jti: string;
	readonly htm: 'GET';
	readonly htu: string;
	readonly iat: number;
	readonly ath: string;
}

export async function signPersonLinkUpgradeProof(
	crypto: SignInCrypto,
	props: {
		readonly key: FleetAdminProofKey;
		/** The exact person-link URL the upgrade is sent to. */
		readonly htu: string;
		/** A fresh UUIDv7 for each upgrade. */
		readonly jti: string;
		readonly issuedAtSeconds: number;
		readonly accessToken: string;
	},
): Promise<string> {
	const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: props.key.publicJwk };
	const claims = {
		jti: props.jti,
		htm: 'GET',
		htu: props.htu,
		iat: props.issuedAtSeconds,
		ath: base64UrlBytes(
			new Uint8Array(
				await crypto.subtle.digest('SHA-256', new TextEncoder().encode(props.accessToken)),
			),
		),
	} satisfies PersonLinkUpgradeProofClaims;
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
