import {
	compactVerify,
	createRemoteJWKSet,
	customFetch,
	decodeProtectedHeader,
	errors,
	type FetchImplementation,
} from 'jose';
import { z } from 'zod';

export const mcpTokenType = 'at+jwt';
export const mcpTokenIssuedAtSkewSeconds = 5;
export const mcpSignedClaims = {
	iss: z.url(),
	iat: z.int().nonnegative(),
	exp: z.int().nonnegative(),
	jti: z.uuidv7(),
	organization_id: z.uuidv7(),
};

export interface McpTokenVerifierOptions {
	readonly issuer: string;
	readonly jwksUrl: URL;
	readonly now?: () => number;
	readonly jwksFetch?: FetchImplementation;
}

type SignatureVerification<Proof> =
	| { readonly kind: 'verified'; readonly proof: Proof }
	| {
			readonly kind: 'refused';
			readonly reason:
				| 'wrong-token-type'
				| 'bad-signature'
				| 'invalid-claims'
				| 'wrong-issuer'
				| 'expired'
				| 'issued-in-future';
	  }
	| { readonly kind: 'unavailable'; readonly reason: 'keys-unreachable' };

export type McpTokenVerification<Proof> =
	| SignatureVerification<Proof>
	| { readonly kind: 'refused'; readonly reason: 'wrong-workspace' | 'wrong-organization' };

class McpKeysUnavailable extends Error {}

/** Only verified bytes reach the profile's closed claim parser. */

export function createMcpSignatureCheck<Claims extends { iss: string; exp: number; iat: number }>(
	options: McpTokenVerifierOptions,
	schema: z.ZodType<Claims>,
): (token: string) => Promise<SignatureVerification<Claims>> {
	const keys = createRemoteJWKSet(
		options.jwksUrl,
		options.jwksFetch === undefined ? {} : { [customFetch]: options.jwksFetch },
	);
	return async (token) => {
		if (token.startsWith('pcv2.')) return { kind: 'refused', reason: 'wrong-token-type' };
		try {
			const header = decodeProtectedHeader(token);
			if (header.typ !== mcpTokenType || header.alg !== 'EdDSA')
				return { kind: 'refused', reason: 'wrong-token-type' };
		} catch {
			return { kind: 'refused', reason: 'wrong-token-type' };
		}
		let payload: unknown;
		try {
			const signed = await compactVerify(
				token,
				async (header, input) => {
					try {
						return await keys(header, input);
					} catch (error) {
						if (
							error instanceof errors.JWKSNoMatchingKey ||
							error instanceof errors.JOSEAlgNotAllowed
						)
							throw error;
						throw new McpKeysUnavailable();
					}
				},
				{ algorithms: ['EdDSA'] },
			);
			payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(signed.payload));
		} catch (error) {
			if (error instanceof McpKeysUnavailable)
				return { kind: 'unavailable', reason: 'keys-unreachable' };
			return { kind: 'refused', reason: 'bad-signature' };
		}
		const claims = schema.safeParse(payload);
		if (!claims.success) return { kind: 'refused', reason: 'invalid-claims' };
		if (claims.data.iss !== options.issuer) return { kind: 'refused', reason: 'wrong-issuer' };
		const now = Math.floor((options.now?.() ?? Date.now()) / 1000);
		if (claims.data.exp <= now) return { kind: 'refused', reason: 'expired' };
		if (claims.data.iat > now + mcpTokenIssuedAtSkewSeconds)
			return { kind: 'refused', reason: 'issued-in-future' };
		return { kind: 'verified', proof: claims.data };
	};
}
