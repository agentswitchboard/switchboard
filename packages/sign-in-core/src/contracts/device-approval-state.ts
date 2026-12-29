import { z } from 'zod';

import { deviceApprovalSelectionSchema } from '#sign-in-core/machine-login/device-approval-claim';
import { deviceRefusals } from '#sign-in-core/pages/device-approval-copy';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const reviewFacts = {
	userCode: z.string(),
	machineLabel: z.string(),
	organizationName: z.string(),
};

export const deviceApprovalPageStateSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('enter'),
		canApproveMachines: z.boolean().optional(),
		pending: z.array(z.strictObject({ userCode: z.string(), machineLabel: z.string() })).readonly(),
	}),
	z.strictObject({ kind: z.literal('approved'), ...reviewFacts }),
	z.strictObject({
		kind: z.literal('recovering'),
		...reviewFacts,
		allowedWorkspaces: deviceApprovalSelectionSchema.shape.allowedWorkspaces,
	}),
	z.strictObject({
		kind: z.literal('review'),
		...reviewFacts,
		/** The browser lists this organization's workspaces itself, over the person's own link. */
		organizationId: organizationIdSchema,
	}),
	z.strictObject({
		kind: z.literal('refused'),
		refusal: z.enum(deviceRefusals),
		userCode: z.string(),
	}),
]);
export type DeviceApprovalPageState = z.infer<typeof deviceApprovalPageStateSchema>;
