import '#sign-in-core/person-link/zod-without-jit';
import type { OrganizationMachineSummary } from '@agent-collaboration/switchboard-auth-ui/machines';
import { z } from 'zod';

const uuidV7 = z.uuidv7();
const millis = z.number().int().nonnegative();
const allowanceState = z.enum(['active', 'withdrawn']);
const encoder = new TextEncoder();
const resourceNameSchema = z.string().refine((name) => {
	const bytes = encoder.encode(name.trim()).length;
	return name.isWellFormed() && bytes >= 1 && bytes <= 256;
});
function refusal<Kind extends string>(
	kind: Kind,
): z.ZodObject<{ kind: z.ZodLiteral<Kind> }, z.core.$strict> {
	return z.strictObject({ kind: z.literal(kind) });
}
const allowance = z.strictObject({
	workspaceId: uuidV7,
	workspaceName: resourceNameSchema.exactOptional(),
	state: allowanceState,
	updatedAtMillis: millis,
});

const organizationMachineWireSchema = z.strictObject({
	machineId: uuidV7,
	enrollmentId: uuidV7,
	enrollmentGeneration: z.number().int().positive(),
	label: z.string(),
	state: z.enum(['active', 'revoked']),
	presence: z.discriminatedUnion('kind', [
		z.strictObject({ kind: z.literal('connected'), connectedSinceMillis: millis }),
		z.strictObject({ kind: z.literal('offline'), lastSeenAtMillis: millis.nullable() }),
		z.strictObject({ kind: z.literal('unknown') }),
	]),
	allowedWorkspaces: z.array(allowance),
	createdAtMillis: millis,
	updatedAtMillis: millis,
});

export function toOrganizationMachineSummary(
	wire: z.infer<typeof organizationMachineWireSchema>,
	formatShortId: (id: string) => string,
): OrganizationMachineSummary {
	return { ...wire, label: wire.label.trim() || formatShortId(wire.machineId) };
}

export const personMachineCalls = {
	listOrganizationMachines: {
		body: z.strictObject({
			operationId: uuidV7,
			after: uuidV7.nullable().optional(),
			limit: z.number().int().min(1).max(100).optional(),
			stateFilter: z.enum(['active', 'revoked', 'all']).optional(),
		}),
		answer: z.strictObject({
			machines: z.array(organizationMachineWireSchema),
			next: uuidV7.nullable(),
		}),
	},
	setMachineWorkspaceAllowance: {
		body: z.strictObject({
			operationId: uuidV7,
			machineId: uuidV7,
			workspaceId: uuidV7,
			state: allowanceState,
		}),
		answer: z.discriminatedUnion('result', [
			z.strictObject({ result: z.literal('applied'), allowance }),
			z.strictObject({
				result: z.literal('refused'),
				reason: z.discriminatedUnion('kind', [
					z.strictObject({
						kind: z.literal('secondFactorRequired'),
						withinSeconds: z.number().int().positive(),
					}),
					refusal('notPermitted'),
					refusal('machineNotFound'),
					refusal('machineRevoked'),
					refusal('workspaceNotFound'),
					refusal('workspaceNotActive'),
					refusal('conflict'),
					refusal('allowanceLimitReached'),
				]),
			}),
		]),
	},
};
