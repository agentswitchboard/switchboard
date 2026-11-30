import { z } from 'zod';

/** The fewest UTF-8 bytes a staging verification secret may have: as long as the auth secret. */
export const stagingVerificationSecretMinimumBytes = 32;

const stagingVerificationSecretValueSchema = z
	.string()
	.refine((value) => !/[\s\p{Cc}]/u.test(value), 'No whitespace or control characters')
	.refine(
		(value) => new TextEncoder().encode(value).byteLength >= stagingVerificationSecretMinimumBytes,
		`At least ${stagingVerificationSecretMinimumBytes} UTF-8 bytes`,
	)
	.brand<'StagingVerificationSecretValue'>();
/** A secret that passed the length and character checks; only the parser below makes one. */
export type StagingVerificationSecretValue = z.infer<typeof stagingVerificationSecretValueSchema>;

/**
 * The host's `STAGING_VERIFICATION_SECRET`, a binding separate from every production secret. Only
 * `configured` can offer the staging verification entry; an absent or refused value leaves it
 * unoffered, which every production deployment is.
 */
export type StagingVerificationSecret =
	| { readonly kind: 'absent' }
	| { readonly kind: 'refused'; readonly reason: 'too-short-or-malformed' }
	| { readonly kind: 'configured'; readonly secret: StagingVerificationSecretValue };

export function parseStagingVerificationSecret(raw: string | undefined): StagingVerificationSecret {
	if (raw === undefined || raw.length === 0) return { kind: 'absent' };
	const parsed = stagingVerificationSecretValueSchema.safeParse(raw);
	return parsed.success
		? { kind: 'configured', secret: parsed.data }
		: { kind: 'refused', reason: 'too-short-or-malformed' };
}
