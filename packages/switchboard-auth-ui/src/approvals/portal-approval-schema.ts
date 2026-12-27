import { z } from 'zod';

import { sessionActionApprovalCardRecordSchema } from './session-action-approval-schema';

/**
 * What one Switchboard Tool Portal approval shows: a caller asks to run one external tool with one
 * account. It carries no arguments. The card receives them apart, as a `PortalArgumentsState`.
 */
export const portalApprovalCardRecordSchema = z.strictObject({
	kind: z.literal('portalToolApproval'),
	requestId: z.string().min(1),
	workspaceId: z.string().min(1),
	workspace: z.string().min(1),
	caller: z.strictObject({
		label: z.string().min(1),
		detail: z.string().min(1).nullable(),
	}),
	/** The agent session that calls, when one does. */
	sessionId: z.string().min(1).nullable(),
	machineId: z.string().min(1).nullable(),
	machineLabel: z.string().min(1).nullable(),
	alias: z.string().min(1),
	/** `personal`: the account belongs to this person, who alone may decide. */
	account: z.enum(['personal', 'shared', 'workspace']),
	toolName: z.string().min(1),
	/** Central's durable approvals share their states. */
	status: sessionActionApprovalCardRecordSchema.shape.status,
	expiresLabel: z.string(),
	decidedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type PortalApprovalCardRecord = z.infer<typeof portalApprovalCardRecordSchema>;
export type PortalApprovalDecision = 'approve' | 'decline';

/** The call's whole arguments, or why there are none. Part of them is never a state. */
export type PortalArgumentsState =
	| { readonly kind: 'loading' }
	/** The JSON text exactly as Central stores it, and its length in UTF-8 bytes. */
	| { readonly kind: 'complete'; readonly rawJson: string; readonly totalBytes: number }
	/** Central no longer keeps the text. */
	| { readonly kind: 'expired' }
	| { readonly kind: 'error' };
