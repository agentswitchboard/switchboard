import {
	approvalUseRecordSchema,
	approvalUseMetaSchema,
	approvalUseKey,
	approvalUseExpiryKey,
	approvalUseMetaKey,
	approvalTokenUseEntryBytes,
	type ApprovalTokenUseDecision,
} from '#tool-host-core/workspace-authority/models/workspace-authority-state';

export interface ExpiredApprovalUseEntry {
	readonly expiryKey: string;
	readonly tokenId: string;
	readonly expiresAtMs: number;
	readonly bytes: number;
}

/** Compute one atomic replay-storage change without reading or mutating the store. */
export function decideApprovalTokenUse(props: {
	readonly existing: unknown;
	readonly meta: unknown;
	readonly expiredEntries: readonly ExpiredApprovalUseEntry[];
	readonly tokenId: string;
	readonly expiresAtMs: number;
	readonly nowMs: number;
	readonly cap: number;
}): ApprovalTokenUseDecision {
	const existing =
		props.existing === undefined ? undefined : approvalUseRecordSchema.parse(props.existing);
	const meta = approvalUseMetaSchema.parse(
		props.meta === undefined ? { totalBytes: 0, count: 0 } : props.meta,
	);
	if (existing !== undefined && existing.expiresAtMs > props.nowMs)
		return { result: { ok: false, reason: 'replayed' } };
	const prunedByToken = new Map<string, { readonly expiryKey: string; readonly bytes: number }>();
	for (const entry of props.expiredEntries) {
		if (entry.expiresAtMs <= props.nowMs && !prunedByToken.has(entry.tokenId))
			prunedByToken.set(entry.tokenId, entry);
	}
	if (existing !== undefined && !prunedByToken.has(props.tokenId))
		prunedByToken.set(props.tokenId, {
			expiryKey: approvalUseExpiryKey(existing.expiresAtMs, props.tokenId),
			bytes: existing.bytes,
		});
	let reclaimedBytes = 0;
	for (const entry of prunedByToken.values()) reclaimedBytes += entry.bytes;
	if (meta.totalBytes < reclaimedBytes || meta.count < prunedByToken.size)
		throw new Error('Replay metadata underflow');
	const bytes = approvalTokenUseEntryBytes(props.tokenId, props.expiresAtMs);
	const totalBytes = meta.totalBytes - reclaimedBytes + bytes;
	if (totalBytes > props.cap) return { result: { ok: false, reason: 'replay-cache-full' } };
	const tokenKey = approvalUseKey(props.tokenId);
	const expiryKey = approvalUseExpiryKey(props.expiresAtMs, props.tokenId);
	const deleteKeys: string[] = [];
	for (const [tokenId, entry] of prunedByToken) {
		if (tokenId !== props.tokenId) deleteKeys.push(approvalUseKey(tokenId));
		if (entry.expiryKey !== expiryKey) deleteKeys.push(entry.expiryKey);
	}
	return {
		result: { ok: true },
		deleteKeys,
		writeToken: { key: tokenKey, value: { expiresAtMs: props.expiresAtMs, bytes } },
		writeExpiry: {
			key: expiryKey,
			value: { tokenId: props.tokenId, expiresAtMs: props.expiresAtMs, bytes },
		},
		writeMeta: {
			key: approvalUseMetaKey,
			value: { totalBytes, count: meta.count - prunedByToken.size + 1 },
		},
	};
}
