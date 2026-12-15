import { and, eq, exists, getTableColumns, gt, notExists, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import { atomicStoreRows } from '#sign-in-core/storage/atomic-store-rows';
import {
	createAuthorizationFenceMutations,
	type CommittedFenceScope,
} from '#sign-in-core/storage/authorization-fence-mutations';
import {
	liveOwnerSessionSchema,
	storedSessionSchema,
	storedUserSchema,
	tokenlessPersonSessionSchema,
	type TokenlessPersonSession,
	type LiveOwnerSession,
	type PersonSessionRecords,
	type SessionRowPresence,
} from '#sign-in-core/storage/models/person-session-records';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import {
	invitation,
	member,
	personOrganizationAuthorizationRevisions,
	session,
	user,
} from '#sign-in-core/storage/sign-in-schema';
import {
	availableStoreValue,
	readStoreValue,
	storeFailure,
} from '#sign-in-core/storage/store-query-results';

export function createPersonSessionStore(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly ownerEmail: string;
	readonly platform: SignInPlatform;
}): PersonSessionRecords {
	const database = props.openDatabase;
	async function providerEmailAllowed(
		email: string,
		verified: boolean,
	): Promise<SignInStoreResult<boolean>> {
		if (!verified) return availableStoreValue(false);
		if (email.toLowerCase() === props.ownerEmail.toLowerCase()) return availableStoreValue(true);
		const now = new Date(props.platform.clock.now());
		const admitted = await readStoreValue(
			async () =>
				database()
					.select({ id: user.id })
					.from(user)
					.where(
						and(
							eq(user.email, email.toLowerCase()),
							exists(
								database().select({ id: member.id }).from(member).where(eq(member.userId, user.id)),
							),
						),
					)
					.limit(1),
			z.array(z.object({ id: z.string() })),
		);
		if (admitted.kind === 'store-unavailable') return admitted;
		if (admitted.value.length > 0) return availableStoreValue(true);
		const invited = await readStoreValue(
			async () =>
				database()
					.select({ id: invitation.id })
					.from(invitation)
					.where(
						and(
							eq(invitation.email, email.toLowerCase()),
							eq(invitation.status, 'pending'),
							gt(invitation.expiresAt, now),
						),
					)
					.limit(1),
			z.array(z.object({ id: z.string() })),
		);
		return invited.kind === 'available' ? availableStoreValue(invited.value.length > 0) : invited;
	}
	async function ensurePersonActive(personId: string): Promise<SignInStoreResult<boolean>> {
		const person = await readStoreValue(
			async () =>
				(await database().select().from(user).where(eq(user.id, personId)).limit(1))[0] ?? null,
			storedUserSchema.nullable(),
		);
		if (person.kind === 'store-unavailable') return person;
		return person.value === null
			? availableStoreValue(false)
			: providerEmailAllowed(person.value.email, person.value.emailVerified);
	}
	async function readPersonSessionWithStatus(
		personId: string,
		sessionId: string,
	): ReturnType<PersonSessionRecords['readPersonSessionWithStatus']> {
		const current = await readStoreValue(
			async () =>
				(
					await database()
						.select({ session: getTableColumns(session), user: getTableColumns(user) })
						.from(session)
						.innerJoin(user, eq(session.userId, user.id))
						.where(and(eq(session.id, sessionId), eq(session.userId, personId)))
						.limit(1)
				)[0] ?? null,
			liveOwnerSessionSchema.nullable(),
		);
		if (current.kind === 'store-unavailable') return current;
		if (current.value === null) return availableStoreValue({ kind: 'revoked' });
		if (current.value.session.expiresAt.getTime() <= props.platform.clock.now())
			return availableStoreValue({ kind: 'expired' });
		if (!current.value.user.emailVerified) return availableStoreValue({ kind: 'revoked' });
		return availableStoreValue({ kind: 'live', current: current.value });
	}
	async function readCurrentSession(
		personId: string,
		sessionId: string,
	): Promise<SignInStoreResult<LiveOwnerSession | null>> {
		const result = await readPersonSessionWithStatus(personId, sessionId);
		if (result.kind === 'store-unavailable') return result;
		return availableStoreValue(result.value.kind === 'live' ? result.value.current : null);
	}
	return {
		async isPersonOrganizationSessionActive(
			personId,
			sessionId,
			organizationId,
		): Promise<SignInStoreResult<boolean>> {
			const current = await readCurrentSession(personId, sessionId);
			if (current.kind === 'store-unavailable') return current;
			if (current.value === null) return availableStoreValue(false);
			const membership = await readStoreValue(
				async () =>
					database()
						.select({ id: member.id })
						.from(member)
						.where(and(eq(member.userId, personId), eq(member.organizationId, organizationId)))
						.limit(1),
				z.array(z.object({ id: z.string() })),
			);
			return membership.kind === 'available'
				? availableStoreValue(membership.value.length === 1)
				: membership;
		},
		async readLiveSessionByToken(token): Promise<SignInStoreResult<TokenlessPersonSession | null>> {
			const now = new Date(props.platform.clock.now());
			const { token: _sessionToken, ...sessionColumns } = getTableColumns(session);
			return readStoreValue(
				async () =>
					(
						await database()
							.select({ session: sessionColumns, user: getTableColumns(user) })
							.from(session)
							.innerJoin(user, eq(session.userId, user.id))
							.where(
								and(
									eq(session.token, token),
									gt(session.expiresAt, now),
									eq(user.emailVerified, true),
								),
							)
							.limit(1)
					)[0] ?? null,
				tokenlessPersonSessionSchema.nullable(),
			);
		},
		async sessionRowByToken(token): Promise<SignInStoreResult<SessionRowPresence>> {
			const row = await readStoreValue(
				async () =>
					(
						await database()
							.select({ id: session.id })
							.from(session)
							.where(eq(session.token, token))
							.limit(1)
					)[0] ?? null,
				z.object({ id: storedSessionSchema.shape.id }).nullable(),
			);
			if (row.kind === 'store-unavailable') return row;
			return availableStoreValue(
				row.value === null ? { kind: 'absent' } : { kind: 'present', id: row.value.id },
			);
		},
		readPersonSession: readCurrentSession,
		readPersonSessionWithStatus,
		providerEmailAllowed,
		ensurePersonActive,
		async isPersonSessionActive(personId, sessionId): Promise<SignInStoreResult<boolean>> {
			const current = await readCurrentSession(personId, sessionId);
			if (current.kind === 'store-unavailable') return current;
			if (current.value === null) return availableStoreValue(false);
			const activeOrganizationId = current.value.session.activeOrganizationId;
			if (activeOrganizationId === null) return ensurePersonActive(personId);
			const membership = await readStoreValue(
				async () =>
					database()
						.select({ id: member.id })
						.from(member)
						.where(
							and(eq(member.userId, personId), eq(member.organizationId, activeOrganizationId)),
						)
						.limit(1),
				z.array(z.object({ id: z.string() })),
			);
			return membership.kind === 'available'
				? availableStoreValue(membership.value.length === 1)
				: membership;
		},
		async readOwnerSession(
			personId,
			sessionId,
		): Promise<SignInStoreResult<LiveOwnerSession | null>> {
			const current = await readCurrentSession(personId, sessionId);
			if (current.kind === 'store-unavailable' || current.value === null) return current;
			const activeOrganizationId = current.value.session.activeOrganizationId;
			if (activeOrganizationId === null) return availableStoreValue(null);
			const owner = await readStoreValue(
				async () =>
					database()
						.select({ id: member.id })
						.from(member)
						.where(
							and(
								eq(member.organizationId, activeOrganizationId),
								eq(member.userId, personId),
								eq(member.role, 'owner'),
							),
						)
						.limit(1),
				z.array(z.object({ id: z.string() })),
			);
			return owner.kind === 'available'
				? availableStoreValue(owner.value.length === 1 ? current.value : null)
				: owner;
		},
		async deleteSession(sessionId): Promise<SignInStoreResult<CommittedFenceScope>> {
			// Release-fence cleanup ends a session like sign-out does: its person's fences move with it.
			try {
				const deleted = await createAuthorizationFenceMutations(props).deleteRows(
					'session',
					eq(session.id, sessionId),
				);
				return availableStoreValue(deleted.committedFence);
			} catch (error) {
				return storeFailure(error);
			}
		},
		async cleanupUnboundPerson(personId): Promise<SignInStoreResult<CommittedFenceScope>> {
			try {
				const now = new Date(props.platform.clock.now());
				const deletable = and(
					eq(user.id, personId),
					notExists(
						database().select({ id: member.id }).from(member).where(eq(member.userId, user.id)),
					),
					notExists(
						database()
							.select({ id: invitation.id })
							.from(invitation)
							.where(
								and(
									eq(invitation.email, user.email),
									eq(invitation.status, 'pending'),
									gt(invitation.expiresAt, now),
								),
							),
					),
					or(
						eq(user.emailVerified, false),
						and(
							eq(user.emailVerified, true),
							notExists(
								database()
									.select({ id: session.id })
									.from(session)
									.where(eq(session.userId, user.id)),
							),
						),
					),
				);
				const deletion = database().delete(user).where(deletable).returning({ id: user.id });
				// r3 section 3, user deletion: every retained pair of a deleted person bumps and
				// goes inactive in the same batch, selected by the deletion's own predicate.
				const fencedAt = props.platform.clock.now();
				const fences = database()
					.update(personOrganizationAuthorizationRevisions)
					.set({
						revision: sql`${personOrganizationAuthorizationRevisions.revision} + ${1}`,
						state: 'inactive',
						nextAttemptAt: fencedAt,
						updatedAt: fencedAt,
					})
					.where(
						and(
							eq(personOrganizationAuthorizationRevisions.personId, personId),
							exists(database().select({ id: user.id }).from(user).where(deletable)),
						),
					)
					.returning({ organizationId: personOrganizationAuthorizationRevisions.organizationId });
				const outcome = await props.platform.runAtomically([fences, deletion]);
				const changed = atomicStoreRows(outcome, 0, z.object({ organizationId: z.string() }));
				return changed.kind === 'store-unavailable'
					? changed
					: availableStoreValue({
							organizationIds: [...new Set(changed.value.map((row) => row.organizationId))],
						});
			} catch (error) {
				return storeFailure(error);
			}
		},
	};
}
