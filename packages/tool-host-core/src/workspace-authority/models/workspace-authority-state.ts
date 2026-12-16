import type { ConsumeApprovalTokenResult } from '@agent-collaboration/tool-engine/mcp-gateway';
import { z } from 'zod';

export const agentAdmissionSchema = z.strictObject({
	state: z.enum(['member', 'removed']),
	persona: z.string().min(1),
});
export type AgentAdmission = z.infer<typeof agentAdmissionSchema>;
export const approvalUseKeyPrefix = 'approval-use:';
export const approvalUseExpiryPrefix = 'approval-use-exp:';
export const approvalUseMetaKey = 'approval-use-meta';
export const defaultApprovalUsePruneBatchLimit = 64;
export const maxApprovalTokenIdBytes = 1024;
export const approvalUseRecordSchema = z.strictObject({
	expiresAtMs: z.number().finite(),
	bytes: z.number().int().positive(),
});
export type ApprovalUseRecord = z.infer<typeof approvalUseRecordSchema>;
export const approvalUseExpiryRecordSchema = approvalUseRecordSchema.extend({
	tokenId: z.string().min(1),
});
export type ApprovalUseExpiryRecord = z.infer<typeof approvalUseExpiryRecordSchema>;
export const approvalUseMetaSchema = z.strictObject({
	totalBytes: z.number().int().nonnegative(),
	count: z.number().int().nonnegative(),
});
export type ApprovalUseMeta = z.infer<typeof approvalUseMetaSchema>;

export function encodeSortableFiniteNumber(value: number): string {
	if (!Number.isFinite(value)) throw new RangeError('Expiry must be finite');
	const view = new DataView(new ArrayBuffer(8));
	view.setFloat64(0, value === 0 ? 0 : value);
	const bits = view.getBigUint64(0);
	const signBit = 1n << 63n;
	const sortable = (bits & signBit) === 0n ? bits ^ signBit : bits ^ ((1n << 64n) - 1n);
	return sortable.toString(16).padStart(16, '0');
}

export function approvalUseKey(tokenId: string): string {
	return `${approvalUseKeyPrefix}${tokenId}`;
}

export function approvalUseExpiryKey(expiresAtMs: number, tokenId: string): string {
	return `${approvalUseExpiryPrefix}${encodeSortableFiniteNumber(expiresAtMs)}:${tokenId}`;
}

export function approvalUseExpiryEndKey(nowMs: number): string {
	return `${approvalUseExpiryPrefix}${encodeSortableFiniteNumber(nowMs)};`;
}

export function approvalTokenUseEntryBytes(tokenId: string, expiresAtMs: number): number {
	return (
		new TextEncoder().encode(JSON.stringify(tokenId)).byteLength + 1 + String(expiresAtMs).length
	);
}

export type ApprovalTokenUseDecision =
	| {
			readonly result: { readonly ok: true };
			readonly deleteKeys: readonly string[];
			readonly writeToken: { readonly key: string; readonly value: ApprovalUseRecord };
			readonly writeExpiry: { readonly key: string; readonly value: ApprovalUseExpiryRecord };
			readonly writeMeta: { readonly key: string; readonly value: ApprovalUseMeta };
	  }
	| { readonly result: Extract<ConsumeApprovalTokenResult, { readonly ok: false }> };
