import { z } from 'zod';

z.config({ jitless: true });

export const machineStateFilterSchema = z.enum(['active', 'revoked', 'all']);
export type MachineStateFilter = z.infer<typeof machineStateFilterSchema>;

export const machineStateSchema = z.enum(['active', 'revoked']);
export type MachineState = z.infer<typeof machineStateSchema>;

export const machineAllowanceStateSchema = z.enum(['active', 'withdrawn']);
export type MachineAllowanceState = z.infer<typeof machineAllowanceStateSchema>;

export const machinesViewModeSchema = z.enum(['list', 'map']);
export type MachinesViewMode = z.infer<typeof machinesViewModeSchema>;

export const machinePresenceSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('connected'), connectedSinceMillis: z.number().int().nonnegative() }),
	z.object({
		kind: z.literal('offline'),
		lastSeenAtMillis: z.number().int().nonnegative().nullable(),
	}),
	z.object({ kind: z.literal('unknown') }),
]);
export type MachinePresence = z.infer<typeof machinePresenceSchema>;

export const machineWorkspaceAllowanceSchema = z.object({
	workspaceId: z.string().min(1),
	workspaceName: z.string().min(1).optional(),
	state: machineAllowanceStateSchema,
	updatedAtMillis: z.number().int().nonnegative(),
});
export type MachineWorkspaceAllowance = z.infer<typeof machineWorkspaceAllowanceSchema>;

export const organizationMachineSummarySchema = z.object({
	machineId: z.string().min(1),
	enrollmentId: z.string().min(1),
	enrollmentGeneration: z.number().int().positive(),
	label: z.string().min(1),
	state: machineStateSchema,
	presence: machinePresenceSchema,
	allowedWorkspaces: z.array(machineWorkspaceAllowanceSchema),
	createdAtMillis: z.number().int().nonnegative(),
	updatedAtMillis: z.number().int().nonnegative(),
});
export type OrganizationMachineSummary = z.infer<typeof organizationMachineSummarySchema>;

export const listOrganizationMachinesRequestSchema = z.object({
	operationId: z.string().min(1),
	after: z.string().min(1).nullable().optional(),
	limit: z.number().int().min(1).max(100).optional(),
	stateFilter: machineStateFilterSchema.optional(),
});
export type ListOrganizationMachinesRequest = z.infer<typeof listOrganizationMachinesRequestSchema>;

export const listOrganizationMachinesResponseSchema = z.object({
	machines: z.array(organizationMachineSummarySchema),
	next: z.string().min(1).nullable(),
});
export type ListOrganizationMachinesResponse = z.infer<
	typeof listOrganizationMachinesResponseSchema
>;
