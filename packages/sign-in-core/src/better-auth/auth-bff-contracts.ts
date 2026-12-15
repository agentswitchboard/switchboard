import { z } from 'zod';

import { webStepUpAcrSchema } from '#sign-in-core/contracts/deployment-configuration';
import {
	organizationMembershipSchema,
	organizationPeopleListRequestSchema,
	organizationPeopleListReplySchema,
	organizationPersonLookupRequestSchema,
	organizationPersonLookupReplySchema,
	personOrganizationContextSchema,
	workspaceMemberCandidateLookupRequestSchema,
	workspaceMemberCandidateLookupReplySchema,
} from '#sign-in-core/contracts/organization-membership';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { acceptedInvitationSchema } from '#sign-in-core/response-release/sign-in-request-handler';
import { organizationIdSchema, personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

export const authBffRefusalSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('session-revoked') }),
	z.strictObject({ kind: z.literal('session-expired') }),
	z.strictObject({ kind: z.literal('not-member') }),
	z.strictObject({ kind: z.literal('role-insufficient') }),
	z.strictObject({
		kind: z.literal('second-factor-required'),
		maxAgeSeconds: z.number().int().nonnegative(),
		acr: webStepUpAcrSchema,
	}),
	z.strictObject({
		kind: z.literal('rate-limited'),
		retryAfterSeconds: z.number().int().nonnegative(),
	}),
	z.strictObject({ kind: z.literal('unavailable') }),
]);
export type AuthBffRefusal = z.infer<typeof authBffRefusalSchema>;
export type AuthBffResult<Payload> =
	| ({ readonly ok: true } & Payload)
	| { readonly ok: false; readonly refusal: AuthBffRefusal };
export const authBffSessionSchema = z.strictObject({ sid: uuid7Schema, sub: personIdSchema });
export const organizationBffActionSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('self-context') }),
	organizationPeopleListRequestSchema.extend({ kind: z.literal('people-list') }),
	organizationPersonLookupRequestSchema.extend({ kind: z.literal('person-membership') }),
	z.strictObject({ kind: z.literal('set-active'), organizationId: organizationIdSchema }),
	z.strictObject({
		kind: z.literal('invite-member'),
		organizationId: organizationIdSchema,
		email: z.email(),
		role: organizationMembershipSchema.shape.role,
	}),
	z.strictObject({
		kind: z.literal('cancel-invitation'),
		organizationId: organizationIdSchema,
		invitationId: uuid7Schema,
	}),
	z.strictObject({ kind: z.literal('accept-invitation'), invitationId: uuid7Schema }),
	z.strictObject({
		kind: z.literal('remove-member'),
		organizationId: organizationIdSchema,
		memberIdOrEmail: z.string().min(1),
	}),
	workspaceMemberCandidateLookupRequestSchema.extend({
		kind: z.literal('workspace-member-candidate'),
	}),
]);
export type OrganizationBffAction = z.infer<typeof organizationBffActionSchema>;
const invitationSchema = acceptedInvitationSchema.shape.invitation.extend({ status: z.string() });
export const organizationBffPayloadSchemas = {
	'self-context': personOrganizationContextSchema,
	'people-list': organizationPeopleListReplySchema,
	'person-membership': organizationPersonLookupReplySchema,
	'set-active': z.object({ id: uuid7Schema, name: z.string(), slug: z.string() }),
	'invite-member': invitationSchema,
	'cancel-invitation': invitationSchema,
	'accept-invitation': acceptedInvitationSchema,
	'remove-member': z.object({ member: acceptedInvitationSchema.shape.member }),
	'workspace-member-candidate': workspaceMemberCandidateLookupReplySchema,
} as const;
export type OrganizationBffAnswer = {
	[Kind in OrganizationBffAction['kind']]: AuthBffResult<{
		readonly action: Kind;
		readonly status: number;
		readonly payload: z.infer<(typeof organizationBffPayloadSchemas)[Kind]>;
	}>;
}[OrganizationBffAction['kind']];

export function authBffRefusalStatus(refusal: AuthBffRefusal): 401 | 403 | 429 | 503 {
	switch (refusal.kind) {
		case 'session-revoked':
		case 'session-expired':
			return 401;
		case 'not-member':
		case 'role-insufficient':
		case 'second-factor-required':
			return 403;
		case 'rate-limited':
			return 429;
		case 'unavailable':
			return 503;
		default:
			return refusal satisfies never;
	}
}
