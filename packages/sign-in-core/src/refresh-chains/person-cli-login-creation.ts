import { and, eq, gt, isNull, sql, type SQL } from 'drizzle-orm';

import type { RefreshChainStorePort } from '#sign-in-core/refresh-chains/refresh-chain-store';
import type { SecondFactorConfirmation } from '#sign-in-core/second-factors/second-factor-step-up';
import {
	oauthRefreshToken,
	personCliDeviceCode,
	personCliLogin,
	session,
} from '#sign-in-core/storage/sign-in-schema';

export interface NewPersonCliLogin {
	readonly id: string;
	readonly userId: string;
	readonly clientId: string;
	readonly organizationId: string;
	readonly dpopJkt: string;
	readonly confirmation: SecondFactorConfirmation;
	readonly approvingSessionId: string;
	readonly sourceDeviceCodeId: string | null;
	readonly expiresAtMs: number;
	readonly createdAtMs: number;
}

/** The row an INSERT ... SELECT stores, in the table's own column order. */
export function newPersonCliLoginSelection(
	login: NewPersonCliLogin,
): Record<keyof typeof personCliLogin.$inferSelect, SQL.Aliased<unknown>> {
	const { confirmation } = login;
	const confirmed = confirmation.kind === 'confirmed' ? confirmation : null;
	return {
		id: sql`${login.id}`.as('id'),
		userId: sql`${login.userId}`.as('user_id'),
		clientId: sql`${login.clientId}`.as('client_id'),
		organizationId: sql`${login.organizationId}`.as('organization_id'),
		dpopJkt: sql`${login.dpopJkt}`.as('dpop_jkt'),
		secondFactorAt: sql`${confirmed?.at ?? null}`.as('second_factor_at'),
		secondFactorMethod: sql`${confirmed?.method ?? null}`.as('second_factor_method'),
		approvingSessionId: sql`${login.approvingSessionId}`.as('approving_session_id'),
		sourceDeviceCodeId: sql`${login.sourceDeviceCodeId}`.as('source_device_code_id'),
		expiresAt: sql`${login.expiresAtMs}`.as('expires_at'),
		revokedAt: sql`null`.as('revoked_at'),
		createdAt: sql`${login.createdAtMs}`.as('created_at'),
		updatedAt: sql`${login.createdAtMs}`.as('updated_at'),
	};
}

export type PersonCliLoginCreation = 'created' | 'refused' | 'failed';

/**
 * Redeems an approved device code into its login and first refresh token, or changes nothing.
 * Only the contender whose login ID the code took inserts anything, so a lost race is an empty
 * commit and never looks like a store failure.
 */
export async function redeemDeviceCodeIntoPersonCliLogin(
	props: RefreshChainStorePort & {
		readonly deviceCodeId: string;
		readonly login: NewPersonCliLogin;
		readonly refreshToken: {
			readonly id: string;
			readonly digest: string;
			readonly resources: readonly string[];
			readonly scopes: readonly string[];
			readonly createdAtMs: number;
		};
		readonly nowMs: number;
	},
): Promise<PersonCliLoginCreation> {
	const { login, refreshToken } = props;
	const database = props.openDatabase();
	const now = new Date(props.nowMs);
	const redeemed = database
		.update(personCliDeviceCode)
		.set({ status: 'redeemed', redeemedCliLoginId: login.id, updatedAt: now })
		.where(
			and(
				eq(personCliDeviceCode.id, props.deviceCodeId),
				eq(personCliDeviceCode.clientId, login.clientId),
				eq(personCliDeviceCode.status, 'approved'),
				gt(personCliDeviceCode.expiresAt, now),
			),
		)
		.returning({ id: personCliDeviceCode.id });
	const created = database
		.insert(personCliLogin)
		.select(
			database
				.select(newPersonCliLoginSelection(login))
				.from(personCliDeviceCode)
				.where(
					and(
						eq(personCliDeviceCode.id, props.deviceCodeId),
						eq(personCliDeviceCode.status, 'redeemed'),
						eq(personCliDeviceCode.redeemedCliLoginId, login.id),
					),
				),
		)
		.returning({ id: personCliLogin.id });
	const issued = database
		.insert(oauthRefreshToken)
		.select(
			database
				.select({
					id: sql`${refreshToken.id}`.as('id'),
					token: sql`${refreshToken.digest}`.as('token'),
					clientId: personCliLogin.clientId,
					sessionId: sql`null`.as('sessionId'),
					userId: personCliLogin.userId,
					referenceId: sql`null`.as('referenceId'),
					authorizationCodeId: sql`null`.as('authorizationCodeId'),
					resources: sql`${JSON.stringify(refreshToken.resources)}`.as('resources'),
					requestedUserInfoClaims: sql`null`.as('requestedUserInfoClaims'),
					expiresAt: personCliLogin.expiresAt,
					createdAt: sql`${refreshToken.createdAtMs}`.as('createdAt'),
					revoked: sql`null`.as('revoked'),
					rotatedAt: sql`null`.as('rotatedAt'),
					rotationReplayResponse: sql`null`.as('rotationReplayResponse'),
					rotationReplayExpiresAt: sql`null`.as('rotationReplayExpiresAt'),
					authTime: sql`null`.as('authTime'),
					confirmation: sql`${JSON.stringify({ jkt: login.dpopJkt })}`.as('confirmation'),
					scopes: sql`${JSON.stringify(refreshToken.scopes)}`.as('scopes'),
					chainId: sql`${login.id}`.as('chain_id'),
					legacyAdoptionState: sql`null`.as('legacy_adoption_state'),
				})
				.from(personCliLogin)
				.where(eq(personCliLogin.id, login.id)),
		)
		.returning({ id: oauthRefreshToken.id });
	return creationOutcome(await props.platform.runAtomically([redeemed, created, issued]));
}

/**
 * Gives the refresh token a loopback sign-in just stored its own login, or changes nothing. The
 * browser session must still be live at `nowMs`: a sign-out during the exchange creates no login.
 */
export async function bindLoopbackRefreshTokenToPersonCliLogin(
	props: RefreshChainStorePort & {
		readonly refreshTokenDigest: string;
		/** The confirmation is copied from the approving session's own row. */
		readonly login: Omit<NewPersonCliLogin, 'confirmation'>;
		readonly nowMs: number;
	},
): Promise<PersonCliLoginCreation> {
	const { login } = props;
	const database = props.openDatabase();
	const unbound = and(
		eq(oauthRefreshToken.token, props.refreshTokenDigest),
		eq(oauthRefreshToken.clientId, login.clientId),
		eq(oauthRefreshToken.userId, login.userId),
		isNull(oauthRefreshToken.revoked),
		isNull(oauthRefreshToken.chainId),
	);
	const created = database
		.insert(personCliLogin)
		.select(
			database
				.select({
					...newPersonCliLoginSelection({ ...login, confirmation: { kind: 'unconfirmed' } }),
					secondFactorAt: sql`${session.secondFactorAt}`.as('second_factor_at'),
					secondFactorMethod: sql`${session.secondFactorMethod}`.as('second_factor_method'),
				})
				.from(oauthRefreshToken)
				.innerJoin(
					session,
					and(eq(session.id, oauthRefreshToken.sessionId), eq(session.userId, login.userId)),
				)
				.where(
					and(
						unbound,
						eq(session.id, login.approvingSessionId),
						gt(session.expiresAt, new Date(props.nowMs)),
					),
				),
		)
		.returning({ id: personCliLogin.id });
	const bound = database
		.update(oauthRefreshToken)
		.set({ chainId: login.id, sessionId: null, expiresAt: new Date(login.expiresAtMs) })
		.where(
			and(
				unbound,
				sql`exists (select 1 from ${personCliLogin} where ${personCliLogin.id} = ${login.id})`,
			),
		)
		.returning({ id: oauthRefreshToken.id });
	return creationOutcome(await props.platform.runAtomically([created, bound]));
}

function creationOutcome(
	result: Awaited<ReturnType<RefreshChainStorePort['platform']['runAtomically']>>,
): PersonCliLoginCreation {
	if (result.kind === 'failed') return 'failed';
	if (result.rows.every((rows) => rows.length === 1)) return 'created';
	return result.rows.every((rows) => rows.length === 0) ? 'refused' : 'failed';
}
