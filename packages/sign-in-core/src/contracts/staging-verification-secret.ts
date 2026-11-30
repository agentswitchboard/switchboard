import { z } from 'zod';

/** The fewest characters a staging verification secret may have: as long as the auth secret. */
export const stagingVerificationSecretMinimumLength = 32;

/**
 * Visible ASCII with no space and no comma, so the secret is one bearer token whose bytes equal its
 * characters, and a second `Authorization` header joined onto it can never still match.
 */
const stagingVerificationSecretValueSchema = z
	.string()
	// The literal's minimum is stagingVerificationSecretMinimumLength.
	.regex(/^[\x21-\x2b\x2d-\x7e]{32,}$/u)
	.brand<'StagingVerificationSecretValue'>();
/** A secret that passed the grammar; only the parser below makes one. */
export type StagingVerificationSecretValue = z.infer<typeof stagingVerificationSecretValueSchema>;

/** The bearer grammar the entry accepts: the same characters as a secret, at any length. */
export const stagingVerificationBearerPattern = /^Bearer ([\x21-\x2b\x2d-\x7e]+)$/u;

/**
 * The host's `STAGING_VERIFICATION_SECRET`, a binding separate from every production secret. Only
 * `configured` can offer the staging verification entry; an absent or refused value leaves it
 * unoffered, which every production deployment is.
 */
export type StagingVerificationSecret =
	| { readonly kind: 'absent' }
	| { readonly kind: 'refused'; readonly reason: 'not-text' | 'malformed' }
	| { readonly kind: 'configured'; readonly secret: StagingVerificationSecretValue };

/** A binding of any shape: a host never fails its other requests over this optional secret. */
export function parseStagingVerificationSecret(raw: unknown): StagingVerificationSecret {
	if (raw === undefined || raw === '') return { kind: 'absent' };
	if (typeof raw !== 'string') return { kind: 'refused', reason: 'not-text' };
	const parsed = stagingVerificationSecretValueSchema.safeParse(raw);
	return parsed.success
		? { kind: 'configured', secret: parsed.data }
		: { kind: 'refused', reason: 'malformed' };
}
