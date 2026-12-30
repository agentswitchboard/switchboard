import { and, asc, eq, exists, gt, sql } from 'drizzle-orm';
import { z } from 'zod';

import {
	organizationMembershipSchema,
	type OrganizationMembership,
} from '#sign-in-core/contracts/organization-membership';
import {
	pendingApprovalDeviceSchema,
	type PendingApprovalDevice,
	type SignedInNavigationPath,
} from '#sign-in-core/contracts/sign-in-navigation';
import type { SignInPlatform, Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import {
	factorSessionState,
	storedFactorSessionSchema,
	type FactorSessionState,
} from '#sign-in-core/second-factors/second-factor-session';
import {
	tokenlessPersonSessionSchema,
	type TokenlessPersonSession,
} from '#sign-in-core/storage/models/person-session-records';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import type { PersonId } from '#sign-in-core/storage/models/sign-in-store';
import {
	deviceCode,
	member,
	organization,
	passkey,
	session,
	twoFactor,
	user,
} from '#sign-in-core/storage/sign-in-schema';
import { availableStoreValue, storeFailure } from '#sign-in-core/storage/store-query-results';

interface NavigationRequest {
	readonly page: SignedInNavigationPath | '/organization-admin';
	readonly routerClientId?: string;
}
type TokenRequest = NavigationRequest & { readonly token: string };
type SessionRequest = NavigationRequest & {
	readonly personId: PersonId;
	readonly sessionId: Uuid7;
};
export interface NavigationBundle {
	readonly current: TokenlessPersonSession;
	readonly factors: FactorSessionState;
	readonly hasPasskey: boolean;
	readonly memberships: readonly OrganizationMembership[];
	readonly pendingDevices: readonly PendingApprovalDevice[];
}
type NavigationRead =
	| { readonly kind: 'live'; readonly bundle: NavigationBundle }
	| { readonly kind: 'expired' }
	| { readonly kind: 'revoked' };
export interface NavigationRecords {
	readonly readNavigationBundleByToken: (
		input: TokenRequest,
	) => Promise<SignInStoreResult<NavigationRead>>;
	readonly readNavigationBundleBySession: (
		input: SessionRequest,
	) => Promise<SignInStoreResult<NavigationRead>>;
}
const sessionRows = z
	.array(
		z.strictObject({ ...tokenlessPersonSessionSchema.shape, factors: storedFactorSessionSchema }),
	)
	.max(1);
export function createNavigationRecords(props: {
	readonly platform: SignInPlatform;
	readonly openDatabase: SignInDatabaseFactory;
}): NavigationRecords {
	async function readBundle(
		input: TokenRequest | SessionRequest,
	): Promise<SignInStoreResult<NavigationRead>> {
		try {
			const { runReadBatch, clock } = props.platform;
			if (!runReadBatch) return { kind: 'store-unavailable', reason: 'database-error' };
			const db = props.openDatabase();
			const now = new Date(clock.now());
			const identity =
				'token' in input
					? eq(session.token, input.token)
					: and(eq(session.id, input.sessionId), eq(session.userId, input.personId));
			const live = and(identity, gt(session.expiresAt, now), eq(user.emailVerified, true));
			// The private app host distinguishes expired sessions from revoked sessions.
			const current = db
				.select({
					// D1 batch rows are keyed by SQL column name before Drizzle reconstructs the tuples.
					session: {
						id: session.id,
						userId: session.userId,
						expiresAt: session.expiresAt,
						createdAt: session.createdAt,
						updatedAt: session.updatedAt,
						ipAddress: session.ipAddress,
						userAgent: session.userAgent,
						activeOrganizationId: session.activeOrganizationId,
					},
					user: {
						id: sql`${user.id}`.as('accountId'),
						name: user.name,
						email: user.email,
						emailVerified: user.emailVerified,
						image: user.image,
						createdAt: sql`${user.createdAt}`.mapWith(user.createdAt).as('accountCreatedAt'),
						updatedAt: sql`${user.updatedAt}`.mapWith(user.updatedAt).as('accountUpdatedAt'),
					},
					factors: {
						secondFactorAt: session.secondFactorAt,
						secondFactorMethod: session.secondFactorMethod,
						secondFactorSetAt: user.secondFactorSetAt,
						twoFactorEnabled: user.twoFactorEnabled,
						hasVerifiedApp: exists(
							db
								.select({ id: twoFactor.id })
								.from(twoFactor)
								.where(and(eq(twoFactor.userId, session.userId), eq(twoFactor.verified, true))),
						),
						hasPasskey: exists(
							db.select({ id: passkey.id }).from(passkey).where(eq(passkey.userId, session.userId)),
						),
					},
				})
				.from(session)
				.innerJoin(user, eq(session.userId, user.id))
				.where('token' in input ? live : identity)
				.limit(1);
			const memberships = db
				.select({
					organizationId: member.organizationId,
					organizationName: organization.name,
					personId: member.userId,
					role: member.role,
				})
				.from(session)
				.innerJoin(user, eq(session.userId, user.id))
				.innerJoin(member, eq(member.userId, session.userId))
				.innerJoin(organization, eq(organization.id, member.organizationId))
				.where(live);
			const devices =
				input.page === '/approvals' && input.routerClientId !== undefined
					? db
							.select({ userCode: deviceCode.userCode, machineLabel: deviceCode.machineLabel })
							.from(session)
							.innerJoin(user, eq(session.userId, user.id))
							.innerJoin(
								deviceCode,
								and(
									eq(deviceCode.userId, session.userId),
									eq(deviceCode.organizationId, session.activeOrganizationId),
								),
							)
							.where(
								and(
									live,
									eq(deviceCode.clientId, input.routerClientId),
									eq(deviceCode.status, 'pending'),
									gt(deviceCode.expiresAt, now),
								),
							)
							.orderBy(asc(deviceCode.expiresAt), asc(deviceCode.id))
							.limit(50)
					: undefined;
			const result = await runReadBatch(
				devices ? [current, memberships, devices] : [current, memberships],
			);
			if (result.kind === 'failed') return { kind: 'store-unavailable', reason: result.reason };
			const sessions = sessionRows.safeParse(result.rows[0]);
			const choices = z.array(organizationMembershipSchema).safeParse(result.rows[1]);
			const pending = z.array(pendingApprovalDeviceSchema).safeParse(devices ? result.rows[2] : []);
			if (
				!sessions.success ||
				!choices.success ||
				!pending.success ||
				result.rows.length !== (devices ? 3 : 2)
			)
				return { kind: 'store-unavailable', reason: 'row-unparseable' };
			const row = sessions.data[0];
			if (!row) return availableStoreValue({ kind: 'revoked' });
			if (row.session.expiresAt <= now) return availableStoreValue({ kind: 'expired' });
			if (!row.user.emailVerified) return availableStoreValue({ kind: 'revoked' });
			return availableStoreValue({
				kind: 'live',
				bundle: {
					current: { session: row.session, user: row.user },
					factors: factorSessionState(row.factors),
					hasPasskey: row.factors.hasPasskey,
					memberships: choices.data,
					pendingDevices: pending.data,
				},
			});
		} catch (error) {
			return storeFailure(error);
		}
	}
	return { readNavigationBundleByToken: readBundle, readNavigationBundleBySession: readBundle };
}
