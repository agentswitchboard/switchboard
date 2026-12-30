import { z } from 'zod';

import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import { oauthRefreshToken } from '#sign-in-core/storage/sign-in-schema';

/** A refresh token as the OAuth provider stores it: every column that existed before 0009. */
const providerRefreshTokenSchema = z.strictObject({
	id: z.uuidv7(),
	token: z.string(),
	clientId: z.string(),
	sessionId: z.string().nullish(),
	userId: z.string(),
	referenceId: z.string().nullish(),
	authorizationCodeId: z.string().nullish(),
	resources: z.string().nullish(),
	requestedUserInfoClaims: z.string().nullish(),
	expiresAt: z.date(),
	createdAt: z.date(),
	revoked: z.date().nullish(),
	rotatedAt: z.date().nullish(),
	rotationReplayResponse: z.string().nullish(),
	rotationReplayExpiresAt: z.date().nullish(),
	authTime: z.date().nullish(),
	confirmation: z.string().nullish(),
	scopes: z.string(),
});

/**
 * Stores a refresh token the provider issued. The same INSERT says that this version wrote it: the
 * column's default marks a token as an earlier version's, for the login adoption to look at, and
 * would let that adoption claim a sign-in that is still in progress. A machine's token joins its
 * enrollment's chain at once; a person's waits for its login.
 */
export async function insertProviderRefreshToken(
	openDatabase: SignInDatabaseFactory,
	input: unknown,
): Promise<Record<string, unknown> | undefined> {
	const token = providerRefreshTokenSchema.parse(input);
	const [stored] = await openDatabase()
		.insert(oauthRefreshToken)
		.values({
			...token,
			chainId: token.referenceId?.includes(':') === true ? token.clientId : null,
			legacyAdoptionState: null,
		})
		.returning();
	return stored;
}
