import { z } from 'zod';

import { organizationChoiceSchema } from '#sign-in-core/contracts/organization-membership';
import { uuid7Schema, type Uuid7 } from '#sign-in-core/contracts/sign-in-platform';

export const organizationPeoplePermission = 'organization:view';
export const signedInNavigationRoutes = [
	{ path: '/approvals', label: 'Approvals', permission: 'person' },
	{ path: '/me', label: 'Security', permission: 'person' },
	{ path: '/machines', label: 'Machines', permission: organizationPeoplePermission },
	{ path: '/people', label: 'People', permission: organizationPeoplePermission },
] as const;
export const signedInNavigationPathSchema = z.enum(
	signedInNavigationRoutes.map((route) => route.path),
);
export type SignedInNavigationPath = z.infer<typeof signedInNavigationPathSchema>;
export function isSignedInNavigationPath(pathname: string): pathname is SignedInNavigationPath {
	return signedInNavigationRoutes.some((route) => route.path === pathname);
}

const approvalsDeeplinkPrefix = '/approvals/';

/**
 * A D118 approval deeplink, `/approvals/<requestId>`. `notDeeplink` is any path outside
 * `/approvals/`; `refused` is a path under it whose single segment is not one canonical
 * (lowercase) UUIDv7, which the route table never admits.
 */
export type ApprovalsDeeplinkPath =
	| { readonly kind: 'notDeeplink' }
	| { readonly kind: 'refused' }
	| { readonly kind: 'deeplink'; readonly requestId: Uuid7 };

/**
 * One approval request ID as a deeplink segment or the `approval=` sign-in continuation carries it:
 * a canonical (lowercase) UUIDv7, or null. One spelling per request; nothing is folded.
 */
export function parseApprovalRequestId(value: string): Uuid7 | null {
	if (value !== value.toLowerCase()) return null;
	const requestId = uuid7Schema.safeParse(value);
	return requestId.success ? requestId.data : null;
}

export function parseApprovalsDeeplinkPath(pathname: string): ApprovalsDeeplinkPath {
	if (!pathname.startsWith(approvalsDeeplinkPrefix)) return { kind: 'notDeeplink' };
	const requestId = parseApprovalRequestId(pathname.slice(approvalsDeeplinkPrefix.length));
	return requestId === null ? { kind: 'refused' } : { kind: 'deeplink', requestId };
}

/** The focused approval page a deeplink or a completed `approval=` continuation lands on. */
export function approvalsDeeplinkPath(requestId: Uuid7): string {
	return `${approvalsDeeplinkPrefix}${requestId}`;
}

/** The `approval=` continuation query a sign-in or setup page carries for one request (D118). */
export function approvalContinuationSearch(requestId: Uuid7): string {
	return `?approval=${encodeURIComponent(requestId)}`;
}

export const switchboardSignOutPath = '/api/auth/switchboard/sign-out';
export const switchboardEndSessionPath = '/api/auth/switchboard/end-session';
export const signOutFailureMessage = 'Couldn’t sign you out. Try again.';

export const pendingApprovalDeviceSchema = z.strictObject({
	userCode: z.string(),
	machineLabel: z.string(),
});
export type PendingApprovalDevice = z.infer<typeof pendingApprovalDeviceSchema>;

export const signedInNavigationStateSchema = z.strictObject({
	page: z.union([
		signedInNavigationPathSchema,
		z.literal('/device'),
		z.literal('/organization-admin'),
	]),
	destinations: z.array(signedInNavigationPathSchema).readonly(),
	activeOrganization: organizationChoiceSchema,
	choices: z.array(organizationChoiceSchema).readonly(),
	showOrganizationAdmin: z.boolean(),
	showMachines: z.boolean().optional(),
	accountEmail: z.string().optional(),
	/** The signed-in person; keys the browser-kept agent surface and task per person (R7). */
	personId: z.string().min(1).optional(),
	pendingDevices: z.array(pendingApprovalDeviceSchema).readonly().optional(),
	/** Set only on `/approvals` reached through a `/approvals/<requestId>` deeplink (D118). */
	focusedApprovalId: uuid7Schema.optional(),
	/** Set on `/approvals` so the island arms passkey confirmation only when a passkey is enrolled. */
	hasEnrolledPasskey: z.boolean().optional(),
	/** Remaining approval second-factor window, sampled by sign-in on `/approvals`. */
	approvalStepUpRemainingMs: z.number().int().nonnegative().optional(),
});
export type SignedInNavigationState = z.infer<typeof signedInNavigationStateSchema>;
