import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { AtomicRunner } from '#sign-in-core/contracts/sign-in-platform';
import { parseMachineEnrollmentMetadata } from '#sign-in-core/machine-login/machine-login-contracts';
import {
	MACHINE_REFRESH_REPLAY_WINDOW_SECONDS,
	MACHINE_REFRESH_TOKEN_TTL_SECONDS,
} from '#sign-in-core/machine-login/machine-token-policy';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import {
	oauthAccessToken,
	oauthClient,
	oauthClientResource,
	oauthRefreshToken,
	oauthResource,
	user,
} from '#sign-in-core/storage/sign-in-schema';

export type MachineRefreshTokenRow = typeof oauthRefreshToken.$inferSelect;
type MachineRefreshStorePort = {
	readonly openDatabase: SignInDatabaseFactory;
	readonly platform: { readonly runAtomically: AtomicRunner };
};

const storedStringsSchema = z.array(z.string());

export function storedOAuthListIncludes(value: string | null, member: string): boolean {
	if (value === null) return false;
	const stored: unknown = JSON.parse(value);
	return storedStringsSchema.parse(stored).includes(member);
}

export async function machineRefreshClientIsEnabled(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly clientId: string;
	readonly organizationId: string;
}): Promise<boolean> {
	const [client] = await props
		.openDatabase()
		.select()
		.from(oauthClient)
		.where(eq(oauthClient.clientId, props.clientId))
		.limit(1);
	if (
		client === undefined ||
		client.disabled ||
		client.tokenEndpointAuthMethod !== 'none' ||
		!storedOAuthListIncludes(client.grantTypes, 'refresh_token')
	)
		return false;
	const metadata = parseMachineEnrollmentMetadata(client.metadata);
	return (
		metadata?.enrollmentId === props.clientId && metadata.organizationId === props.organizationId
	);
}

export async function machineRefreshResourceIsEnabled(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly clientId: string;
	readonly machineAudience: string;
}): Promise<boolean> {
	const [resource] = await props
		.openDatabase()
		.select({ disabled: oauthResource.disabled })
		.from(oauthResource)
		.innerJoin(oauthClientResource, eq(oauthResource.identifier, oauthClientResource.resourceId))
		.where(
			and(
				eq(oauthResource.identifier, props.machineAudience),
				eq(oauthClientResource.clientId, props.clientId),
			),
		)
		.limit(1);
	return resource !== undefined && !resource.disabled;
}

export async function readMachineRefreshToken(
	openDatabase: SignInDatabaseFactory,
	credential: { readonly id: string } | { readonly token: string },
): Promise<MachineRefreshTokenRow | null> {
	const [refresh] = await openDatabase()
		.select()
		.from(oauthRefreshToken)
		.where(
			'id' in credential
				? eq(oauthRefreshToken.id, credential.id)
				: eq(oauthRefreshToken.token, credential.token),
		)
		.limit(1);
	return refresh ?? null;
}

export async function machineRefreshUserExists(
	openDatabase: SignInDatabaseFactory,
	userId: string,
): Promise<boolean> {
	const rows = await openDatabase()
		.select({ id: user.id })
		.from(user)
		.where(eq(user.id, userId))
		.limit(1);
	return rows.length === 1;
}

export async function commitMachineRefreshRotation(
	props: MachineRefreshStorePort & {
		readonly predecessorId: string;
		readonly successorId: string;
		readonly successorDigest: string;
		readonly encryptedReplay: string;
		readonly issuedAtSeconds: number;
		readonly rotatedAtMs: number;
	},
): Promise<'rotated' | 'lost-race' | 'failed'> {
	const database = props.openDatabase();
	const rotatedAt = new Date(props.rotatedAtMs);
	const predecessor = database
		.update(oauthRefreshToken)
		.set({
			revoked: rotatedAt,
			rotatedAt,
			rotationReplayResponse: props.encryptedReplay,
			rotationReplayExpiresAt: new Date(
				props.rotatedAtMs + MACHINE_REFRESH_REPLAY_WINDOW_SECONDS * 1000,
			),
		})
		.where(and(eq(oauthRefreshToken.id, props.predecessorId), isNull(oauthRefreshToken.revoked)))
		.returning({ id: oauthRefreshToken.id });
	// The encrypted replay distinguishes this writer even when competing requests share a clock tick.
	const successor = database
		.insert(oauthRefreshToken)
		.select(
			database
				.select({
					id: sql<string>`${props.successorId}`.as('id'),
					token: sql<string>`${props.successorDigest}`.as('token'),
					clientId: oauthRefreshToken.clientId,
					sessionId: oauthRefreshToken.sessionId,
					userId: oauthRefreshToken.userId,
					referenceId: oauthRefreshToken.referenceId,
					authorizationCodeId: oauthRefreshToken.authorizationCodeId,
					resources: oauthRefreshToken.resources,
					requestedUserInfoClaims: oauthRefreshToken.requestedUserInfoClaims,
					expiresAt:
						sql<number>`${(props.issuedAtSeconds + MACHINE_REFRESH_TOKEN_TTL_SECONDS) * 1000}`.as(
							'expiresAt',
						),
					createdAt: sql<number>`${props.issuedAtSeconds * 1000}`.as('createdAt'),
					revoked: sql`null`.as('revoked'),
					rotatedAt: sql`null`.as('rotatedAt'),
					rotationReplayResponse: sql`null`.as('rotationReplayResponse'),
					rotationReplayExpiresAt: sql`null`.as('rotationReplayExpiresAt'),
					authTime: oauthRefreshToken.authTime,
					confirmation: oauthRefreshToken.confirmation,
					scopes: oauthRefreshToken.scopes,
				})
				.from(oauthRefreshToken)
				.where(
					and(
						eq(oauthRefreshToken.id, props.predecessorId),
						eq(oauthRefreshToken.rotatedAt, rotatedAt),
						eq(oauthRefreshToken.rotationReplayResponse, props.encryptedReplay),
					),
				),
		)
		.returning({ id: oauthRefreshToken.id });
	const result = await props.platform.runAtomically([predecessor, successor]);
	if (result.kind === 'failed') return 'failed';
	const [retired, inserted] = result.rows;
	if (retired?.length === 1 && inserted?.length === 1) return 'rotated';
	if (retired?.length === 0 && inserted?.length === 0) return 'lost-race';
	return 'failed';
}

export async function invalidateMachineRefreshFamily(
	props: MachineRefreshStorePort & {
		readonly clientId: string;
		readonly userId: string;
	},
): Promise<void> {
	const database = props.openDatabase();
	const family = and(
		eq(oauthRefreshToken.clientId, props.clientId),
		eq(oauthRefreshToken.userId, props.userId),
	);
	const result = await props.platform.runAtomically([
		database
			.delete(oauthAccessToken)
			.where(
				inArray(
					oauthAccessToken.refreshId,
					database.select({ id: oauthRefreshToken.id }).from(oauthRefreshToken).where(family),
				),
			)
			.returning({ id: oauthAccessToken.id }),
		database.delete(oauthRefreshToken).where(family).returning({ id: oauthRefreshToken.id }),
	]);
	if (result.kind === 'failed') throw new Error('Machine refresh family invalidation failed');
}
