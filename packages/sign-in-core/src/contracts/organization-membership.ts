import { z } from 'zod';

import { organizationIdSchema, personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

export const organizationMembershipSchema = z.strictObject({
	organizationId: organizationIdSchema,
	organizationName: z.string(),
	personId: personIdSchema,
	role: z.enum(['owner', 'member']),
});
export type OrganizationMembership = z.infer<typeof organizationMembershipSchema>;
export const organizationChoiceSchema = organizationMembershipSchema.pick({
	organizationId: true,
	organizationName: true,
	role: true,
});
export type OrganizationChoice = z.infer<typeof organizationChoiceSchema>;
export const personOrganizationContextSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('signed-out') }),
	z.strictObject({ kind: z.literal('unavailable') }),
	z.strictObject({
		kind: z.literal('available'),
		choices: z.array(organizationChoiceSchema).readonly(),
		activeOrganizationId: organizationIdSchema.nullable(),
	}),
]);
export type PersonOrganizationContext = z.infer<typeof personOrganizationContextSchema>;
export const personMembershipAnswerSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('member'), role: organizationMembershipSchema.shape.role }),
	z.strictObject({ kind: z.literal('invited') }),
	z.strictObject({ kind: z.literal('not-member') }),
]);
export type PersonMembershipAnswer = z.infer<typeof personMembershipAnswerSchema>;
const refusedOrUnavailable = [
	z.strictObject({ kind: z.literal('refused') }),
	z.strictObject({ kind: z.literal('unavailable') }),
] as const;
export const organizationPersonLookupRequestSchema = z.strictObject({
	organizationId: organizationIdSchema,
	email: z.string().trim().toLowerCase().pipe(z.email()),
});
export type OrganizationPersonLookupRequest = z.infer<typeof organizationPersonLookupRequestSchema>;
export const organizationPersonLookupReplySchema = z.discriminatedUnion('kind', [
	...personMembershipAnswerSchema.options,
	...refusedOrUnavailable,
]);
export type OrganizationPersonLookupReply = z.infer<typeof organizationPersonLookupReplySchema>;
/** The workspace Add member lookup: one exact email to one active member of the organization. */
export const workspaceMemberCandidateLookupPath =
	'/api/auth/organization/workspace-member-candidate';
export const workspaceMemberCandidateLookupRequestSchema = z.strictObject({
	organizationId: organizationIdSchema,
	email: z.string().trim().toLowerCase().pipe(z.email()),
});
export type WorkspaceMemberCandidateLookupRequest = z.infer<
	typeof workspaceMemberCandidateLookupRequestSchema
>;
/** Only what Add member needs: never a member, invitation or role ID, and never another person. */
export const workspaceMemberCandidateSchema = z.strictObject({
	personId: personIdSchema,
	displayName: z.string(),
	email: z.email(),
});
/**
 * `not-found` covers a pending invitation, a removed member, another organization's member and an
 * unknown email alike, so the answer never tells them apart.
 */
export const workspaceMemberCandidateLookupReplySchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('candidate'), candidate: workspaceMemberCandidateSchema }),
	z.strictObject({ kind: z.literal('not-found') }),
	...refusedOrUnavailable,
]);
export type WorkspaceMemberCandidateLookupReply = z.infer<
	typeof workspaceMemberCandidateLookupReplySchema
>;
export const PEOPLE_PAGE_SIZE = 50;
export const organizationPeopleListRequestSchema = z.strictObject({
	organizationId: organizationIdSchema,
	offset: z.coerce.number().int().nonnegative().multipleOf(PEOPLE_PAGE_SIZE),
});
export type OrganizationPeopleListRequest = z.infer<typeof organizationPeopleListRequestSchema>;
export const organizationPeopleMemberSchema = z.strictObject({
	name: z.string(),
	email: z.email(),
	role: organizationMembershipSchema.shape.role,
});
export const organizationPeopleInvitationSchema = z.strictObject({
	email: z.email(),
	role: organizationMembershipSchema.shape.role,
});
export const organizationPeopleListReplySchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('available'),
		members: z.array(organizationPeopleMemberSchema).max(PEOPLE_PAGE_SIZE).readonly(),
		memberTotal: z.number().int().nonnegative(),
		nextOffset: z.number().int().nonnegative().nullable(),
		invitations: z.array(organizationPeopleInvitationSchema).readonly(),
	}),
	...refusedOrUnavailable,
]);
export type OrganizationPeopleListReply = z.infer<typeof organizationPeopleListReplySchema>;
