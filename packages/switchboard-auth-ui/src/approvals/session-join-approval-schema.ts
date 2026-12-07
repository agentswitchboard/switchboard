import { z } from 'zod';

z.config({ jitless: true });

/**
 * View-side lifecycle of one D118 durable `session_join` approval card.
 * `decided` means a different approver settled it; the card does not know which way.
 * This is the card's view model, not the Central wire codec (pending the migration 0028 contract).
 */
export const sessionJoinApprovalStatusSchema = z.enum([
	'waiting',
	'approved',
	'declined',
	'decided',
	'expired',
	'cancelled',
]);
export type SessionJoinApprovalStatus = z.infer<typeof sessionJoinApprovalStatusSchema>;

export const sessionJoinApprovalRecordSchema = z.strictObject({
	requestId: z.string().min(1),
	status: sessionJoinApprovalStatusSchema,
	/** Human-scaled expiry text supplied by the caller (for example `Expires in 9m`). */
	expiresLabel: z.string().min(1),
	/** Agent harness that started the direct CLI session (for example `claude-code`). */
	harness: z.string().min(1),
	sessionId: z.string().min(1),
	machineLabel: z.string().min(1),
	workspaceName: z.string().min(1),
	workspaceId: z.string().min(1),
});
export type SessionJoinApprovalRecord = z.infer<typeof sessionJoinApprovalRecordSchema>;

export function isTerminalSessionJoinStatus(status: SessionJoinApprovalStatus): boolean {
	return status !== 'waiting';
}
