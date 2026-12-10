import { z } from 'zod';

import { deviceApprovalPageStateSchema } from '#sign-in-core/contracts/device-approval-state';
import { organizationChoiceSchema } from '#sign-in-core/contracts/organization-membership';
import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

/** The server decides each page's state; browser islands only render it. Each
 * island root is marked with this attribute and carries its state as JSON in
 * `data-island-state`, parsed at entry. */
export const signInIslandAttribute = 'data-sign-in-island';

const sameOriginPathSchema = z
	.string()
	.startsWith('/')
	.refine((path) => !path.startsWith('//'));

const resumeProfileSchema = z.enum(['management', 'fleet']);

const factorPageStateSchema = z.enum(['hidden', 'enroll-app', 'confirm', 'confirmed']);

const organizationSetupSchema = z.strictObject({
	organizationId: z.string(),
	state: z.enum(['settingUp', 'ready']),
});

const signInTurnstileSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('widget'), siteKey: z.string() }),
	z.strictObject({ kind: z.literal('disabled-for-staging') }),
]);
export type SignInTurnstile = z.infer<typeof signInTurnstileSchema>;

export const signInIslandStateSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('sign-in'),
		turnstile: signInTurnstileSchema,
		callback: z.string(),
		continueLocation: sameOriginPathSchema,
		resumeProfile: resumeProfileSchema.optional(),
	}),
	z.strictObject({
		kind: z.literal('owner-ready'),
		callback: z.string(),
		continueLocation: sameOriginPathSchema,
		resume: z.string().nullable(),
		resumeProfile: resumeProfileSchema.optional(),
		deviceUserCode: z.string().optional(),
		/** D118 `approval=` continuation, kept across setup steps like `deviceUserCode`. */
		approvalRequestId: uuid7Schema.optional(),
		createOrganization: z.boolean(),
		noOrganization: z.boolean(),
		showNavigationLink: z.boolean(),
		showOrganizationAdmin: z.boolean(),
		showPeopleLink: z.boolean(),
		showMachinesLink: z.boolean(),
		organizationSetup: organizationSetupSchema.optional(),
		factorPage: factorPageStateSchema,
		/** Set when `factorPage` is `confirm`: the confirmation offers a passkey only when one is enrolled. */
		hasEnrolledPasskey: z.boolean().optional(),
		memberships: z.array(organizationChoiceSchema).readonly(),
		selectionRequired: z.boolean(),
		activeOrganizationId: organizationIdSchema.nullable(),
		accountEmail: z.string().optional(),
	}),
	z.strictObject({
		kind: z.literal('factor-enrollment'),
		totpURI: z.string().startsWith('otpauth://totp/'),
		secret: z.string().min(1),
		backupCodes: z.array(z.string().min(1)).min(1),
		ownerReadyLocation: sameOriginPathSchema,
		resume: z.string().nullable(),
		resumeProfile: resumeProfileSchema.optional(),
		deviceUserCode: z.string().optional(),
		approvalRequestId: uuid7Schema.optional(),
	}),
	z.strictObject({
		kind: z.literal('recovery-codes'),
		codes: z.array(z.string().min(1)).min(1),
		ownerReadyLocation: sameOriginPathSchema,
		resumeProfile: resumeProfileSchema.optional(),
	}),
	z.strictObject({
		kind: z.literal('factor-refusal'),
		reason: z.enum(['refused', 'limited']),
		ownerReadyLocation: sameOriginPathSchema,
		resumeProfile: resumeProfileSchema.optional(),
	}),
	z.strictObject({
		kind: z.literal('signed-in-navigation'),
		navigation: signedInNavigationStateSchema,
	}),
	z.strictObject({
		kind: z.literal('device-approval'),
		navigation: signedInNavigationStateSchema,
		device: deviceApprovalPageStateSchema,
	}),
	z.strictObject({
		kind: z.literal('device-sign-in'),
		signInLocation: sameOriginPathSchema,
	}),
	z.strictObject({
		kind: z.literal('organization-people'),
		organizationId: organizationIdSchema,
		organizationName: z.string(),
	}),
	z.strictObject({
		kind: z.literal('organization-admin'),
		organizationId: organizationIdSchema,
		organizationName: z.string(),
		viewerPersonId: z.string().min(1).optional(),
		/** The page's first create operation ID; the island mints the next one when central answers. */
		operationId: uuid7Schema,
		showPeopleLink: z.boolean(),
		navigation: signedInNavigationStateSchema.optional(),
	}),
	z.strictObject({
		kind: z.literal('auth-error'),
		errorCode: z.string().nullable(),
	}),
	z.strictObject({
		kind: z.literal('consent-notice'),
		hasActiveOrganization: z.boolean(),
		showOrganizationAdmin: z.boolean(),
		showPeopleLink: z.boolean(),
		showMachinesLink: z.boolean(),
	}),
]);
export type SignInIslandState = z.infer<typeof signInIslandStateSchema>;
