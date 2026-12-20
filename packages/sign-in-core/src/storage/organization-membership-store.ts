import { and, asc, count, eq, notExists, sql } from 'drizzle-orm';
import { z } from 'zod';

import {
	organizationMembershipSchema,
	organizationPeopleMemberSchema,
	PEOPLE_PAGE_SIZE,
	workspaceMemberCandidateSchema,
	type OrganizationMembership,
} from '#sign-in-core/contracts/organization-membership';
import type { SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import {
	personMembershipFactsSchema,
	organizationPeoplePageSchema,
	type PersonMembershipFacts,
	type OrganizationPeoplePage,
} from '#sign-in-core/organizations/checked-read-transitions';
import type {
	OrganizationProvisioningStore,
	OrganizationFleetState,
} from '#sign-in-core/organizations/organization-provisioning';
import { atomicStoreRows } from '#sign-in-core/storage/atomic-store-rows';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import {
	organizationIdSchema,
	type OrganizationId,
	type PersonId,
} from '#sign-in-core/storage/models/sign-in-store';
import {
	invitation,
	member,
	organization,
	user,
	organizationAuthorizationRevisions as revisions,
} from '#sign-in-core/storage/sign-in-schema';
import {
	availableStoreValue,
	readStoreValue,
	storeFailure,
} from '#sign-in-core/storage/store-query-results';

/** An active member of one organization, as the workspace Add member lookup releases them. */
export type ActiveOrganizationMember = z.infer<typeof workspaceMemberCandidateSchema>;

const stampedRecord = z.strictObject({
	id: organizationIdSchema,
	fleetState: z.enum(['ready', 'settingUp']),
	fleetStampSent: z.string().nullable(),
	fleetStampSigningKeyId: z.string().nullable(),
	revisionState: z.enum(['active', 'stopped', 'deleted']).nullable(),
});
export type StampedOrganization = z.infer<typeof stampedRecord>;
export interface OrganizationMembershipRecords extends OrganizationProvisioningStore {
	readonly readPersonMembershipFacts: (request: {
		readonly organizationId: OrganizationId;
		readonly email: string;
	}) => Promise<SignInStoreResult<PersonMembershipFacts>>;
	readonly listOrganizationPeople: (request: {
		readonly organizationId: OrganizationId;
		readonly offset: number;
	}) => Promise<SignInStoreResult<OrganizationPeoplePage>>;
	/**
	 * The one active member of the organization whose email matches, ignoring case, or null. A
	 * pending invitation, a removed member and another organization's member are all null.
	 */
	readonly readActiveOrganizationMemberByEmail: (request: {
		readonly organizationId: OrganizationId;
		readonly email: string;
	}) => Promise<SignInStoreResult<ActiveOrganizationMember | null>>;
	readonly stampedOrganizationRecords: () => Promise<
		SignInStoreResult<readonly StampedOrganization[]>
	>;
	readonly readyOrganizationIds: () => Promise<SignInStoreResult<readonly OrganizationId[]>>;
	readonly readMemberRole: (request: {
		readonly organizationId: OrganizationId;
		readonly personId: PersonId;
	}) => Promise<SignInStoreResult<string | null>>;
	readonly membershipsForPerson: (
		personId: string,
	) => Promise<SignInStoreResult<readonly OrganizationMembership[]>>;
}

/** Each method opens a fresh view; activeOrganizationId is never a permission cache. */
export function createOrganizationMembershipStore(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly platform: Pick<SignInPlatform, 'runAtomically'>;
}): OrganizationMembershipRecords {
	const openDatabase = props.openDatabase;
	return {
		async readPersonMembershipFacts(request): Promise<SignInStoreResult<PersonMembershipFacts>> {
			const membership = await readStoreValue(
				async () =>
					(
						await openDatabase()
							.select({ role: member.role })
							.from(member)
							.innerJoin(user, eq(member.userId, user.id))
							.where(
								and(
									eq(member.organizationId, request.organizationId),
									eq(user.email, request.email),
								),
							)
							.limit(1)
					)[0] ?? null,
				organizationMembershipSchema.pick({ role: true }).nullable(),
			);
			if (membership.kind === 'store-unavailable') return membership;
			if (membership.value !== null)
				return availableStoreValue({ kind: 'member', role: membership.value.role });
			return readStoreValue(async () => {
				const rows = await openDatabase()
					.select({ id: invitation.id, status: invitation.status, expiresAt: invitation.expiresAt })
					.from(invitation)
					.where(
						and(
							eq(invitation.organizationId, request.organizationId),
							eq(invitation.email, request.email),
						),
					)
					.orderBy(asc(invitation.id));
				return {
					kind: 'invitations',
					rows: rows.map(({ id, status, expiresAt }) => ({
						id,
						status,
						expiresAt: expiresAt.getTime(),
					})),
				};
			}, personMembershipFactsSchema);
		},
		async listOrganizationPeople(request): Promise<SignInStoreResult<OrganizationPeoplePage>> {
			try {
				const database = openDatabase();
				const membersQuery = database
					.select({ name: user.name, email: user.email, role: member.role })
					.from(member)
					.innerJoin(user, eq(member.userId, user.id))
					.where(eq(member.organizationId, request.organizationId))
					.orderBy(asc(member.createdAt), asc(member.id))
					.limit(PEOPLE_PAGE_SIZE)
					.offset(request.offset);
				const totalQuery = database
					.select({ total: count() })
					.from(member)
					.where(eq(member.organizationId, request.organizationId));
				const invitationsQuery = database
					.select({
						id: invitation.id,
						status: invitation.status,
						expiresAt: invitation.expiresAt,
						email: invitation.email,
						role: invitation.role,
					})
					.from(invitation)
					.where(
						and(
							eq(invitation.organizationId, request.organizationId),
							notExists(
								database
									.select({ id: member.id })
									.from(member)
									.innerJoin(user, eq(member.userId, user.id))
									.where(
										and(
											eq(member.organizationId, request.organizationId),
											eq(user.email, invitation.email),
										),
									),
							),
						),
					)
					.orderBy(asc(invitation.id));
				const outcome = await props.platform.runAtomically([
					membersQuery,
					totalQuery,
					invitationsQuery,
				]);
				const members = atomicStoreRows(outcome, 0, organizationPeopleMemberSchema);
				if (members.kind === 'store-unavailable') return members;
				const total = atomicStoreRows(
					outcome,
					1,
					z.strictObject({ total: organizationPeoplePageSchema.shape.memberTotal }),
				);
				if (total.kind === 'store-unavailable') return total;
				const invitations = atomicStoreRows(
					outcome,
					2,
					z.object({
						id: z.string(),
						status: z.string(),
						expiresAt: z.date(),
						email: z.string(),
						role: z.string().nullable(),
					}),
				);
				if (invitations.kind === 'store-unavailable') return invitations;
				const parsed = organizationPeoplePageSchema.safeParse({
					members: members.value,
					memberTotal: total.value[0]?.total,
					offset: request.offset,
					invitations: invitations.value.map(({ id, status, expiresAt, email, role }) => ({
						id,
						status,
						expiresAt: expiresAt.getTime(),
						email,
						role,
					})),
				});
				return parsed.success
					? availableStoreValue(parsed.data)
					: { kind: 'store-unavailable', reason: 'row-unparseable' };
			} catch (error) {
				return storeFailure(error);
			}
		},
		readActiveOrganizationMemberByEmail(
			request,
		): Promise<SignInStoreResult<ActiveOrganizationMember | null>> {
			// A member row exists only while the membership is active: removal deletes it.
			return readStoreValue(
				async () =>
					(
						await openDatabase()
							.select({ personId: user.id, displayName: user.name, email: user.email })
							.from(member)
							.innerJoin(user, eq(member.userId, user.id))
							.where(
								and(
									eq(member.organizationId, request.organizationId),
									eq(sql<string>`lower(${user.email})`, request.email.toLowerCase()),
								),
							)
							.limit(1)
					)[0] ?? null,
				workspaceMemberCandidateSchema.nullable(),
			);
		},
		async stampedOrganizationRecords() {
			return readStoreValue(
				async () =>
					openDatabase()
						.select({
							id: organization.id,
							fleetState: organization.fleetState,
							fleetStampSent: organization.fleetStampSent,
							fleetStampSigningKeyId: organization.fleetStampSigningKeyId,
							revisionState: revisions.state,
						})
						.from(organization)
						.leftJoin(revisions, eq(revisions.id, organization.id))
						.where(
							sql`${organization.fleetState} = 'ready' OR ${organization.fleetStampSent} IS NOT NULL OR ${organization.fleetStampSigningKeyId} IS NOT NULL`,
						),
				z.array(stampedRecord),
			);
		},
		async readyOrganizationIds(): Promise<SignInStoreResult<readonly OrganizationId[]>> {
			const rows = await readStoreValue(
				async () =>
					openDatabase()
						.select({ id: organization.id })
						.from(organization)
						.where(eq(organization.fleetState, 'ready')),
				z.array(z.strictObject({ id: organizationIdSchema })),
			);
			return rows.kind === 'available' ? availableStoreValue(rows.value.map(({ id }) => id)) : rows;
		},
		async readMemberRole(request): Promise<SignInStoreResult<string | null>> {
			const result = await readStoreValue(
				async () =>
					(
						await openDatabase()
							.select({ role: member.role })
							.from(member)
							.where(
								and(
									eq(member.organizationId, request.organizationId),
									eq(member.userId, request.personId),
								),
							)
							.limit(1)
					)[0] ?? null,
				z.strictObject({ role: z.string() }).nullable(),
			);
			return result.kind === 'available' ? availableStoreValue(result.value?.role ?? null) : result;
		},
		membershipsForPerson(personId): Promise<SignInStoreResult<readonly OrganizationMembership[]>> {
			return readStoreValue(
				async () =>
					openDatabase()
						.select({
							organizationId: member.organizationId,
							organizationName: organization.name,
							personId: member.userId,
							role: member.role,
						})
						.from(member)
						.innerJoin(organization, eq(member.organizationId, organization.id))
						.where(eq(member.userId, personId)),
				z.array(organizationMembershipSchema),
			);
		},
		async readFleetState(
			organizationId,
		): Promise<SignInStoreResult<OrganizationFleetState | null>> {
			const result = await readStoreValue(
				async () =>
					(
						await openDatabase()
							.select({ state: organization.fleetState })
							.from(organization)
							.where(eq(organization.id, organizationId))
							.limit(1)
					)[0] ?? null,
				z.strictObject({ state: z.enum(['settingUp', 'ready']) }).nullable(),
			);
			return result.kind === 'available'
				? availableStoreValue(result.value?.state ?? null)
				: result;
		},
		async markFleetReady(organizationId): Promise<SignInStoreResult<void>> {
			try {
				const updated = await readStoreValue(
					async () =>
						openDatabase()
							.update(organization)
							.set({ fleetState: 'ready' })
							.where(eq(organization.id, organizationId))
							.returning({ id: organization.id }),
					z.array(z.strictObject({ id: organizationIdSchema })),
				);
				if (updated.kind === 'store-unavailable') return updated;
				return updated.value.length === 1
					? availableStoreValue(undefined)
					: { kind: 'store-unavailable', reason: 'database-error' };
			} catch (error) {
				return storeFailure(error);
			}
		},
	};
}
