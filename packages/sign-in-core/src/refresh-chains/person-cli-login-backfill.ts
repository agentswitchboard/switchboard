import { and, eq, exists, gt, isNotNull, isNull, like, or, sql } from 'drizzle-orm';

import type { SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import {
	awaitsLegacyAdoption,
	member,
	oauthRefreshToken,
	personCliDeviceCode,
	personCliLogin,
	session,
} from '#sign-in-core/storage/sign-in-schema';
import { availableStoreValue } from '#sign-in-core/storage/store-query-results';

export interface PersonCliLoginBackfill {
	readonly loginsAdopted: number;
}

/**
 * Gives command-line refresh tokens the version before 0009 wrote their own login, where the
 * organization they were approved for is certain: the one organization their session's device codes
 * name, or the person's only organization. It deletes nothing. It decides about each token once:
 * one it skips is deferred, and keeps depending on its browser session until its own next refresh,
 * whatever memberships change meanwhile. Tokens this version issues are never looked at. A session
 * that ended before `nowMs` is never brought back, even while its row remains. Machine tokens that
 * version wrote during a rolling deploy join their enrollment's chain. A failed run changes nothing.
 */
export async function backfillClearPersonCliLogins(
	platform: Pick<SignInPlatform, 'runAtomically'> & {
		readonly openDatabase: SignInDatabaseFactory;
	},
	nowMs: number,
): Promise<SignInStoreResult<PersonCliLoginBackfill>> {
	const database = platform.openDatabase();
	const now = new Date(nowMs);
	// CASE keeps one unreadable confirmation from failing the statement for every other row.
	const proofKey = sql<string>`case when json_valid(${oauthRefreshToken.confirmation}) then json_extract(${oauthRefreshToken.confirmation}, '$.jkt') end`;
	const redeemedBySession = and(
		eq(personCliDeviceCode.userId, oauthRefreshToken.userId),
		eq(personCliDeviceCode.clientId, oauthRefreshToken.clientId),
		eq(personCliDeviceCode.approverSessionId, oauthRefreshToken.sessionId),
		eq(personCliDeviceCode.status, 'redeemed'),
	);
	const deviceOrganization = sql<string>`(select min(${personCliDeviceCode.organizationId}) from ${personCliDeviceCode} where ${redeemedBySession})`;
	const onlyOrganization = sql<string>`(select min(${member.organizationId}) from ${member} where ${member.userId} = ${oauthRefreshToken.userId})`;
	const oneLiveDeviceOrganization = and(
		isNull(oauthRefreshToken.authorizationCodeId),
		sql`(select count(distinct ${personCliDeviceCode.organizationId}) from ${personCliDeviceCode} where ${redeemedBySession}) = 1`,
		exists(
			database
				.select({ id: member.id })
				.from(member)
				.where(
					and(
						eq(member.userId, oauthRefreshToken.userId),
						sql`${member.organizationId} = ${deviceOrganization}`,
					),
				),
		),
	);
	const oneOrganizationWithoutConflict = and(
		sql`(select count(*) from ${member} where ${member.userId} = ${oauthRefreshToken.userId}) = 1`,
		sql`not exists (select 1 from ${personCliDeviceCode} where ${redeemedBySession} and ${personCliDeviceCode.organizationId} <> ${onlyOrganization})`,
	);
	const machineChains = database
		.update(oauthRefreshToken)
		.set({ chainId: sql`${oauthRefreshToken.clientId}`, legacyAdoptionState: null })
		.where(
			and(
				awaitsLegacyAdoption,
				isNull(oauthRefreshToken.chainId),
				like(oauthRefreshToken.referenceId, '%:%'),
			),
		)
		.returning({ id: oauthRefreshToken.id });
	const adopted = database
		.insert(personCliLogin)
		.select(
			database
				.select({
					id: sql<string>`${oauthRefreshToken.id}`.as('id'),
					userId: sql<string>`${oauthRefreshToken.userId}`.as('user_id'),
					clientId: sql<string>`${oauthRefreshToken.clientId}`.as('client_id'),
					organizationId:
						sql<string>`case when ${oneLiveDeviceOrganization} then ${deviceOrganization} else ${onlyOrganization} end`.as(
							'organization_id',
						),
					dpopJkt: proofKey.as('dpop_jkt'),
					secondFactorAt: sql<number | null>`${session.secondFactorAt}`.as('second_factor_at'),
					secondFactorMethod: sql<string | null>`${session.secondFactorMethod}`.as(
						'second_factor_method',
					),
					approvingSessionId: sql<string>`${session.id}`.as('approving_session_id'),
					sourceDeviceCodeId: sql<null>`null`.as('source_device_code_id'),
					expiresAt: sql<number>`${oauthRefreshToken.expiresAt}`.as('expires_at'),
					revokedAt: sql<null>`null`.as('revoked_at'),
					createdAt: sql<number>`${oauthRefreshToken.createdAt}`.as('created_at'),
					updatedAt: sql<number>`${oauthRefreshToken.createdAt}`.as('updated_at'),
				})
				.from(oauthRefreshToken)
				.innerJoin(
					session,
					and(
						eq(session.id, oauthRefreshToken.sessionId),
						eq(session.userId, oauthRefreshToken.userId),
					),
				)
				.where(
					and(
						awaitsLegacyAdoption,
						isNull(oauthRefreshToken.revoked),
						isNull(oauthRefreshToken.chainId),
						isNull(oauthRefreshToken.referenceId),
						isNotNull(proofKey),
						gt(session.expiresAt, now),
						gt(oauthRefreshToken.expiresAt, now),
						or(oneLiveDeviceOrganization, oneOrganizationWithoutConflict),
					),
				),
		)
		.onConflictDoNothing()
		.returning({ id: personCliLogin.id });
	const linked = database
		.update(oauthRefreshToken)
		.set({ chainId: sql`${oauthRefreshToken.id}`, legacyAdoptionState: null })
		.where(
			and(
				awaitsLegacyAdoption,
				isNull(oauthRefreshToken.chainId),
				exists(
					database
						.select({ id: personCliLogin.id })
						.from(personCliLogin)
						.where(eq(personCliLogin.id, oauthRefreshToken.id)),
				),
			),
		)
		.returning({ id: oauthRefreshToken.id });
	// A used token has nothing left to adopt, so it is not a login that was skipped.
	const clearedNonDeferred = database
		.update(oauthRefreshToken)
		.set({ legacyAdoptionState: null })
		.where(
			and(
				awaitsLegacyAdoption,
				or(
					isNotNull(oauthRefreshToken.revoked),
					isNotNull(oauthRefreshToken.chainId),
					isNotNull(oauthRefreshToken.referenceId),
				),
			),
		)
		.returning({ id: oauthRefreshToken.id });
	const deferred = database
		.update(oauthRefreshToken)
		.set({ legacyAdoptionState: 'deferred' })
		.where(awaitsLegacyAdoption)
		.returning({ id: oauthRefreshToken.id });
	const result = await platform.runAtomically([
		machineChains,
		adopted,
		linked,
		clearedNonDeferred,
		deferred,
	]);
	return result.kind === 'failed'
		? { kind: 'store-unavailable', reason: result.reason }
		: availableStoreValue({ loginsAdopted: result.rows[2]?.length ?? 0 });
}

/**
 * The hosts' entry point: one bounded run that never throws. It reports what it adopted and why
 * it could not run. Finding nothing to adopt is not an event: every new Worker isolate finds that.
 */
export async function runPersonCliLoginBackfill(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly platform: Pick<SignInPlatform, 'runAtomically' | 'clock' | 'log'>;
}): Promise<SignInStoreResult<PersonCliLoginBackfill>> {
	const { platform, openDatabase } = props;
	const result = await backfillClearPersonCliLogins(
		{ openDatabase, runAtomically: platform.runAtomically },
		platform.clock.now(),
	);
	if (result.kind === 'store-unavailable')
		platform.log({ kind: 'person-cli-login-backfill-unavailable', reason: result.reason });
	else if (result.value.loginsAdopted > 0)
		platform.log({ kind: 'person-cli-login-backfill-complete', ...result.value });
	return result;
}
