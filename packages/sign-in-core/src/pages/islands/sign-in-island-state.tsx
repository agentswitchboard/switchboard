import '#sign-in-core/pages/islands/zod-without-jit';
import { z } from 'zod';

import { deviceApprovalPageStateSchema } from '#sign-in-core/contracts/device-approval-state';
import { deviceReturnToPath } from '#sign-in-core/contracts/device-continuation';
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

const resumeProfileSchema = z.enum(['management', 'fleet', 'web']);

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

export const signedInAppStateSchema = z
	.strictObject({
		kind: z.literal('signed-in-app'),
		navigation: signedInNavigationStateSchema,
		centralWebSocketOrigin: z.string().nullable(),
		authOrigin: z
			.string()
			.url()
			.refine((origin) => new URL(origin).origin === origin)
			.optional(),
		appOrigin: z
			.string()
			.url()
			.refine((origin) => new URL(origin).origin === origin)
			.optional(),
		initialRouteContext: z
			.discriminatedUnion('kind', [
				z.strictObject({
					kind: z.literal('organization-admin'),
					operationId: uuid7Schema,
					viewerPersonId: z.string().min(1).optional(),
				}),
				z.strictObject({ kind: z.literal('contribution'), id: z.string().min(1) }),
			])
			.optional(),
	})
	.refine(
		({ navigation, initialRouteContext }) =>
			navigation.page !== '/device' &&
			(navigation.page === '/organization-admin') ===
				(initialRouteContext?.kind === 'organization-admin') &&
			(navigation.page === '/approvals' || navigation.focusedApprovalId === undefined),
	);

export type SignedInAppState = z.infer<typeof signedInAppStateSchema>;

export const signedInRouteAnswerSchema = z.discriminatedUnion('kind', [
	signedInAppStateSchema,
	z.strictObject({ kind: z.literal('signed-out'), signInLocation: sameOriginPathSchema }),
	z.strictObject({ kind: z.literal('redirect'), location: sameOriginPathSchema }),
	z.strictObject({ kind: z.literal('refused') }),
]);
export type SignedInRouteAnswer = z.infer<typeof signedInRouteAnswerSchema>;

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
		deviceReturnTo: z.literal(deviceReturnToPath).optional(),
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
		passkeyOnlyStepUp: z.boolean().optional(),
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
		deviceReturnTo: z.literal(deviceReturnToPath).optional(),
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
	signedInAppStateSchema,
	z.strictObject({
		kind: z.literal('device-approval'),
		appOrigin: z
			.string()
			.url()
			.refine((origin) => new URL(origin).origin === origin)
			.optional(),
		navigation: signedInNavigationStateSchema,
		device: deviceApprovalPageStateSchema,
	}),
	z.strictObject({
		kind: z.literal('device-sign-in'),
		purpose: z.enum(['machine-login', 'enter-code']),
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
