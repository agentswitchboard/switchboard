import { and, desc, eq, exists, gt, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import type { PersonFleetAuthorizationSnapshot } from '#sign-in-core/organizations/person-fleet-issuance';
import {
	secondFactorConfirmationSchema,
	type SecondFactorConfirmation,
} from '#sign-in-core/second-factors/second-factor-step-up';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import { personIdSchema, type OrganizationId } from '#sign-in-core/storage/models/sign-in-store';
import {
	invitation,
	member,
	organizationAuthorizationRevisions as organizationFence,
	personCliLogin,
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
	/**
	 * The same authorities for one CLI login and its own organization, in one statement. Null when
	 * the login is absent, revoked, expired or for another organization. It needs no browser
	 * session; a live one only lends its confirmation when that is fresher.
	 */
	readonly readPersonCliLoginSnapshot: (
		personId: string,
		cliLoginId: string,
		organizationId?: OrganizationId,
	) => Promise<SignInStoreResult<PersonFleetAuthorizationSnapshot | null>>;
	/**
	 * The authorities behind a CLI access token, whose `sid` names its login, or before 0009 the
	 * browser session that approved it. Once any login answers to that `sid` it alone decides: a
	 * revoked or expired login is refused even while the browser session is still live.
	 */
	readonly readCliOrSessionPersonFleetSnapshot: (
		personId: string,
		sid: string,
		organizationId: OrganizationId,
		dpopJkt?: string,
	) => Promise<SignInStoreResult<PersonFleetAuthorizationSnapshot | null>>;
	/** Whether the login a `sid` names may act for the organization; `unmatched` names no login. */
	readonly readPersonCliLoginActivity: (
		personId: string,
		sid: string,
		organizationId: string,
	) => Promise<SignInStoreResult<'active' | 'inactive' | 'unmatched'>>;
}

const authorityRowShape = {
	memberRole: z.string().nullable(),
	subjectId: z.string().nullable(),
	subjectRevision: z.number().int().nullable(),
	subjectState: z.enum(['active', 'inactive']).nullable(),
	organizationRevision: z.number().int().nullable(),
	organizationState: z.enum(['active', 'stopped', 'deleted']).nullable(),
	organizationPolicyDigest: z.string().nullable(),
};
const authorityRowSchema = z.object(authorityRowShape);
const snapshotRowSchema = z.strictObject({
	personId: personIdSchema,
	sessionId: uuid7Schema,
	sessionExpiresAt: z.date(),
	organizationId: z.string().nullable(),
	secondFactorAt: z.number().int().nullable(),
	secondFactorMethod: z.string().nullable(),
	...authorityRowShape,
});
const cliLoginRowSchema = z.strictObject({
	organizationId: uuid7Schema,
	expiresAt: z.date(),
	revokedAt: z.date().nullable(),
	emailVerified: z.boolean(),
	secondFactorAt: z.number().int().nullable(),
	secondFactorMethod: z.string().nullable(),
	sessionSecondFactorAt: z.number().int().nullable(),
	sessionSecondFactorMethod: z.string().nullable(),
	...authorityRowShape,
});

/** One selection for every kind of caller, so no authority is read differently for one of them. */
const authorityColumns = {
	memberRole: member.role,
	subjectId: personFence.id,
	subjectRevision: personFence.revision,
	subjectState: personFence.state,
	organizationRevision: organizationFence.revision,
	organizationState: organizationFence.state,
	organizationPolicyDigest: organizationFence.permissionPolicyDigest,
};

function authoritiesFromRow(
	row: z.infer<typeof authorityRowSchema>,
): Pick<PersonFleetAuthorizationSnapshot, 'memberRole' | 'subject' | 'organizationFence'> {
	return {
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
	};
}

function storedConfirmation(at: number | null, method: string | null): SecondFactorConfirmation {
	return at === null || method === null
		? { kind: 'unconfirmed' }
		: secondFactorConfirmationSchema.parse({ kind: 'confirmed', at, method });
}

function fresherConfirmation(
	login: SecondFactorConfirmation,
	browser: SecondFactorConfirmation,
): SecondFactorConfirmation {
	return browser.kind === 'confirmed' && (login.kind === 'unconfirmed' || browser.at > login.at)
		? browser
		: login;
}

/** A login that matched and cannot act is refused, which is not the same as no login at all. */
type CliLoginLookup =
	| { readonly kind: 'unmatched' }
	| { readonly kind: 'refused' }
	| { readonly kind: 'live'; readonly snapshot: PersonFleetAuthorizationSnapshot };

function cliLoginNamed(personId: string, cliLoginId: string): SQL | undefined {
	return and(eq(personCliLogin.id, cliLoginId), eq(personCliLogin.userId, personId));
}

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
						...authorityColumns,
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
				confirmation: storedConfirmation(row.secondFactorAt, row.secondFactorMethod),
				...authoritiesFromRow(row),
			},
		});
	}
	/** The newest login `identity` matches, revoked and expired ones included. */
	async function lookUpCliLogin(
		identity: SQL | undefined,
		organizationId: string | undefined,
	): Promise<SignInStoreResult<CliLoginLookup>> {
		const nowMs = props.platform.clock.now();
		const scope = personCliLogin.organizationId;
		const rows = await readStoreValue(
			async () =>
				props
					.openDatabase()
					.select({
						organizationId: personCliLogin.organizationId,
						expiresAt: personCliLogin.expiresAt,
						revokedAt: personCliLogin.revokedAt,
						emailVerified: user.emailVerified,
						secondFactorAt: personCliLogin.secondFactorAt,
						secondFactorMethod: personCliLogin.secondFactorMethod,
						sessionSecondFactorAt: session.secondFactorAt,
						sessionSecondFactorMethod: session.secondFactorMethod,
						...authorityColumns,
					})
					.from(personCliLogin)
					.innerJoin(user, eq(user.id, personCliLogin.userId))
					.leftJoin(
						session,
						and(
							eq(session.id, personCliLogin.approvingSessionId),
							eq(session.userId, personCliLogin.userId),
							gt(session.expiresAt, new Date(nowMs)),
						),
					)
					.leftJoin(
						member,
						and(eq(member.userId, personCliLogin.userId), eq(member.organizationId, scope)),
					)
					.leftJoin(
						personFence,
						and(
							eq(personFence.personId, personCliLogin.userId),
							eq(personFence.organizationId, scope),
						),
					)
					.leftJoin(organizationFence, eq(organizationFence.id, scope))
					.where(identity)
					.orderBy(desc(personCliLogin.createdAt))
					.limit(1),
			z.array(cliLoginRowSchema).max(1),
		);
		if (rows.kind === 'store-unavailable') return rows;
		const row = rows.value[0];
		if (row === undefined) return availableStoreValue({ kind: 'unmatched' });
		if (
			row.revokedAt !== null ||
			row.expiresAt.getTime() <= nowMs ||
			!row.emailVerified ||
			(organizationId !== undefined && organizationId !== row.organizationId)
		)
			return availableStoreValue({ kind: 'refused' });
		return availableStoreValue({
			kind: 'live',
			snapshot: {
				sessionExpiresAt: epochMillisecondsSchema.parse(row.expiresAt.getTime()),
				organizationId: row.organizationId,
				confirmation: fresherConfirmation(
					storedConfirmation(row.secondFactorAt, row.secondFactorMethod),
					storedConfirmation(row.sessionSecondFactorAt, row.sessionSecondFactorMethod),
				),
				...authoritiesFromRow(row),
			},
		});
	}
	async function readPersonFleetSnapshot(
		...[personId, sessionId, organizationId]: Parameters<
			PersonFleetAuthorizationRecords['readPersonFleetSnapshot']
		>
	): ReturnType<PersonFleetAuthorizationRecords['readPersonFleetSnapshot']> {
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
		readPersonFleetSnapshot,
		async readPersonCliLoginSnapshot(personId, cliLoginId, organizationId) {
			const login = await lookUpCliLogin(cliLoginNamed(personId, cliLoginId), organizationId);
			if (login.kind === 'store-unavailable') return login;
			return availableStoreValue(login.value.kind === 'live' ? login.value.snapshot : null);
		},
		async readCliOrSessionPersonFleetSnapshot(personId, sid, organizationId, dpopJkt) {
			const named = await lookUpCliLogin(cliLoginNamed(personId, sid), organizationId);
			if (named.kind === 'store-unavailable') return named;
			const login =
				named.value.kind === 'unmatched' && dpopJkt !== undefined
					? await lookUpCliLogin(
							and(
								eq(personCliLogin.approvingSessionId, sid),
								eq(personCliLogin.userId, personId),
								eq(personCliLogin.organizationId, organizationId),
								eq(personCliLogin.dpopJkt, dpopJkt),
							),
							organizationId,
						)
					: named;
			if (login.kind === 'store-unavailable') return login;
			if (login.value.kind === 'unmatched')
				return readPersonFleetSnapshot(personId, sid, organizationId);
			return availableStoreValue(login.value.kind === 'live' ? login.value.snapshot : null);
		},
		async readPersonCliLoginActivity(personId, sid, organizationId) {
			const login = await lookUpCliLogin(cliLoginNamed(personId, sid), organizationId);
			if (login.kind === 'store-unavailable') return login;
			if (login.value.kind === 'unmatched') return availableStoreValue('unmatched');
			return availableStoreValue(
				login.value.kind === 'live' && login.value.snapshot.memberRole !== null
					? 'active'
					: 'inactive',
			);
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
