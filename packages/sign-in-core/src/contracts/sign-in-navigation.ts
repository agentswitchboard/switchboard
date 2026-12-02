import { z } from 'zod';

import { organizationChoiceSchema } from '#sign-in-core/contracts/organization-membership';

export const organizationPeoplePermission = 'organization:view';
export const signedInNavigationRoutes = [
	{ path: '/approvals', label: 'Approvals', permission: 'person' },
	{ path: '/me', label: 'Security', permission: 'person' },
	{ path: '/people', label: 'People', permission: organizationPeoplePermission },
] as const;
export const signedInNavigationPathSchema = z.enum(
	signedInNavigationRoutes.map((route) => route.path),
);
export type SignedInNavigationPath = z.infer<typeof signedInNavigationPathSchema>;
export function isSignedInNavigationPath(pathname: string): pathname is SignedInNavigationPath {
	return signedInNavigationRoutes.some((route) => route.path === pathname);
}
export const switchboardSignOutPath = '/api/auth/switchboard/sign-out';
export const signOutFailureMessage = "Couldn't sign you out; try again";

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
	pendingDevices: z.array(pendingApprovalDeviceSchema).readonly().optional(),
});
export type SignedInNavigationState = z.infer<typeof signedInNavigationStateSchema>;
