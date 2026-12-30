import { and, eq, exists, gt, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import type { PersonFleetAuthorizationSnapshot } from '#sign-in-core/organizations/person-fleet-issuance';
import { secondFactorConfirmationSchema } from '#sign-in-core/second-factors/second-factor-step-up';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import { personIdSchema, type OrganizationId } from '#sign-in-core/storage/models/sign-in-store';
import {
	invitation,
	member,
	organizationAuthorizationRevisions as organizationFence,
	personOrganizationAuthorizationRevisions as personFence,
	session,
	user,
} from '#sign-in-core/storage/sign-in-schema';
import { availableStoreValue, readStoreValue } from '#sign-in-core/storage/store-query-results';

interface BrowserSnapshot {
	readonly caller: {
		readonly personId: z.infer<typeof personIdSchema>;
		readonly sessionId: z.infer<typeof uuid7Schema>;
	};
	readonly snapshot: PersonFleetAuthorizationSnapshot;
}
export interface PersonFleetAuthorizationRecords {
	readonly readBrowserPersonFleetSnapshotByToken: (
		token: string,
		organizationId: OrganizationId,
	) => Promise<SignInStoreResult<BrowserSnapshot | null>>;
	/**
	 * One statement, so every authority it returns was read at the same point in the store. The
	 * membership and fences are the session's active organization's, or the named organization's
	 * when one is given (C8: a person's link names its organization in the path).
	 */
	readonly readPersonFleetSnapshot: (
		personId: string,
		sessionId: string,
		organizationId?: OrganizationId | { readonly browserOrganizationId: OrganizationId },
	) => Promise<SignInStoreResult<PersonFleetAuthorizationSnapshot | null>>;
}

const snapshotRowSchema = z.strictObject({
	personId: personIdSchema,
	sessionId: uuid7Schema,
	sessionExpiresAt: z.date(),
	organizationId: z.string().nullable(),
	secondFactorAt: z.number().int().nullable(),
	secondFactorMethod: z.string().nullable(),
	memberRole: z.string().nullable(),
	subjectId: z.string().nullable(),
	subjectRevision: z.number().int().nullable(),
	subjectState: z.enum(['active', 'inactive']).nullable(),
	organizationRevision: z.number().int().nullable(),
	organizationState: z.enum(['active', 'stopped', 'deleted']).nullable(),
	organizationPolicyDigest: z.string().nullable(),
});

export function createPersonFleetAuthorizationStore(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly platform: SignInPlatform;
	readonly ownerEmail: string;
}): PersonFleetAuthorizationRecords {
	async function readSnapshot(
		identity: SQL | undefined,
		organizationId?: OrganizationId,
	): Promise<SignInStoreResult<BrowserSnapshot | null>> {
		const database = props.openDatabase();
		const scope = organizationId ?? session.activeOrganizationId;
		const rows = await readStoreValue(
			async () =>
				database
					.select({
						personId: session.userId,
						sessionId: session.id,
						sessionExpiresAt: session.expiresAt,
						organizationId: session.activeOrganizationId,
						secondFactorAt: session.secondFactorAt,
						secondFactorMethod: session.secondFactorMethod,
						memberRole: member.role,
						subjectId: personFence.id,
						subjectRevision: personFence.revision,
						subjectState: personFence.state,
						organizationRevision: organizationFence.revision,
						organizationState: organizationFence.state,
						organizationPolicyDigest: organizationFence.permissionPolicyDigest,
					})
					.from(session)
					.innerJoin(user, and(eq(user.id, session.userId), eq(user.emailVerified, true)))
					.leftJoin(
						member,
						and(eq(member.userId, session.userId), eq(member.organizationId, scope)),
					)
					.leftJoin(
						personFence,
						and(eq(personFence.personId, session.userId), eq(personFence.organizationId, scope)),
					)
					.leftJoin(organizationFence, eq(organizationFence.id, scope))
					.where(identity)
					.limit(1),
			z.array(snapshotRowSchema).max(1),
		);
		if (rows.kind === 'store-unavailable') return rows;
		const row = rows.value[0];
		if (row === undefined) return availableStoreValue(null);
		return availableStoreValue({
			caller: { personId: row.personId, sessionId: row.sessionId },
			snapshot: {
				sessionExpiresAt: epochMillisecondsSchema.parse(row.sessionExpiresAt.getTime()),
				organizationId: organizationId ?? row.organizationId,
				confirmation:
					row.secondFactorAt === null || row.secondFactorMethod === null
						? { kind: 'unconfirmed' }
						: secondFactorConfirmationSchema.parse({
								kind: 'confirmed',
								at: row.secondFactorAt,
								method: row.secondFactorMethod,
							}),
				memberRole: row.memberRole,
				subject:
					row.subjectId === null || row.subjectRevision === null || row.subjectState === null
						? null
						: { id: row.subjectId, revision: row.subjectRevision, state: row.subjectState },
				organizationFence:
					row.organizationRevision === null ||
					row.organizationState === null ||
					row.organizationPolicyDigest === null
						? null
						: {
								revision: row.organizationRevision,
								state: row.organizationState,
								permissionPolicyDigest: row.organizationPolicyDigest,
							},
			},
		});
	}
	function activeBrowserSession(now: Date): SQL | undefined {
		const db = props.openDatabase();

		// The selected membership establishes session activity even when the link names another organization.
		const activeMember = exists(
			db
				.select({ id: member.id })
				.from(member)
				.where(
					and(
						eq(member.userId, session.userId),
						eq(member.organizationId, session.activeOrganizationId),
					),
				),
		);
		const email = sql<string>`lower(${user.email})`;
		const admittedWithoutSelection = and(
			isNull(session.activeOrganizationId),
			or(
				eq(email, props.ownerEmail.toLowerCase()),
				exists(db.select({ id: member.id }).from(member).where(eq(member.userId, session.userId))),
				exists(
					db
						.select({ id: invitation.id })
						.from(invitation)
						.where(
							and(
								eq(invitation.email, email),
								eq(invitation.status, 'pending'),
								gt(invitation.expiresAt, now),
							),
						),
				),
			),
		);

		return or(and(isNotNull(session.activeOrganizationId), activeMember), admittedWithoutSelection);
	}
	return {
		async readPersonFleetSnapshot(personId, sessionId, organizationId) {
			const result = await readSnapshot(
				and(
					eq(session.id, sessionId),
					eq(session.userId, personId),
					typeof organizationId === 'object'
						? activeBrowserSession(new Date(props.platform.clock.now()))
						: undefined,
				),
				typeof organizationId === 'object' ? organizationId.browserOrganizationId : organizationId,
			);
			return result.kind === 'store-unavailable'
				? result
				: availableStoreValue(result.value?.snapshot ?? null);
		},
		async readBrowserPersonFleetSnapshotByToken(token, organizationId) {
			const now = new Date(props.platform.clock.now());
			return readSnapshot(
				and(eq(session.token, token), gt(session.expiresAt, now), activeBrowserSession(now)),
				organizationId,
			);
		},
	};
}
