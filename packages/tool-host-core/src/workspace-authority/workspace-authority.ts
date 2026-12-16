import type { ConsumeApprovalTokenResult } from '@agent-collaboration/tool-engine/mcp-gateway';
import { z } from 'zod';

import type { WorkspaceAuthorizationPort } from '#tool-host-core/hosted-mcp-proxy/models/hosted-mcp-proxy-ports';
import {
	workspaceMembershipRow,
	storedWorkspaceMembership,
} from '#tool-host-core/workspace-authority/agent-admission-rules';
import {
	createAgentRemovalAuthority,
	agentRemovalSchema,
	type AgentManagementAuthority,
} from '#tool-host-core/workspace-authority/agent-retirement';
import {
	decideApprovalTokenUse,
	type ExpiredApprovalUseEntry,
} from '#tool-host-core/workspace-authority/approval-token-use-rules';
import type { Clock } from '#tool-host-core/workspace-authority/models/authority-clock';
import {
	approvalUseKey,
	approvalUseExpiryPrefix,
	approvalUseExpiryEndKey,
	approvalUseMetaKey,
	approvalUseRecordSchema,
	approvalUseMetaSchema,
	approvalUseExpiryRecordSchema,
	defaultApprovalUsePruneBatchLimit,
	maxApprovalTokenIdBytes,
	approvalTokenUseEntryBytes,
	type ApprovalUseRecord,
	type ApprovalUseMeta,
} from '#tool-host-core/workspace-authority/models/workspace-authority-state';
import type {
	WorkspaceAuthorityStore,
	WorkspaceAuthorityTransaction,
} from '#tool-host-core/workspace-authority/models/workspace-authority-store';

async function collectExpiredEntriesToReclaim(props: {
	readonly storage: WorkspaceAuthorityTransaction;
	readonly nowMs: number;
	readonly tokenId: string;
	readonly expiresAtMs: number;
	readonly existing: ApprovalUseRecord | undefined;
	readonly meta: ApprovalUseMeta;
	readonly cap: number;
	readonly limit: number;
}): Promise<readonly ExpiredApprovalUseEntry[]> {
	const entries: ExpiredApprovalUseEntry[] = [];
	const reclaimedIds = new Set<string>();
	let reclaimedBytes = 0;
	if (props.existing !== undefined) {
		reclaimedIds.add(props.tokenId);
		reclaimedBytes += props.existing.bytes;
	}
	const end = approvalUseExpiryEndKey(props.nowMs);
	const newBytes = approvalTokenUseEntryBytes(props.tokenId, props.expiresAtMs);
	async function collectBatch(startAfter?: string): Promise<readonly ExpiredApprovalUseEntry[]> {
		const batch = await props.storage.list({
			...(startAfter === undefined ? { start: approvalUseExpiryPrefix } : { startAfter }),
			end,
			limit: props.limit,
		});
		let lastKey: string | undefined;
		for (const [expiryKey, raw] of batch) {
			const entry = approvalUseExpiryRecordSchema.parse(raw);
			entries.push({ ...entry, expiryKey });
			if (entry.expiresAtMs <= props.nowMs && !reclaimedIds.has(entry.tokenId)) {
				reclaimedIds.add(entry.tokenId);
				reclaimedBytes += entry.bytes;
			}
			lastKey = expiryKey;
		}
		if (
			props.meta.totalBytes - reclaimedBytes + newBytes > props.cap &&
			batch.size === props.limit &&
			lastKey !== undefined
		)
			return collectBatch(lastKey);
		return entries;
	}
	return collectBatch();
}

export function createWorkspaceAuthority(props: {
	readonly store: WorkspaceAuthorityStore;
	readonly clock: Pick<Clock, 'nowMs'>;
	readonly cap: number;
	readonly pruneBatchLimit?: number;
}): WorkspaceAuthorizationPort & AgentManagementAuthority {
	const pruneBatchLimit = z
		.number()
		.int()
		.positive()
		.parse(props.pruneBatchLimit ?? defaultApprovalUsePruneBatchLimit);
	return {
		...createAgentRemovalAuthority(props.store),
		readMembership: async (agentClientId) =>
			storedWorkspaceMembership(await props.store.read(`member:${agentClientId}`)),
		setMembership: async (agentClientId, persona) => {
			const row = workspaceMembershipRow({ agentClientId, persona, state: 'member' });
			await props.store.transaction(async (storage) => {
				const stored = await storage.read(`member-removal:${agentClientId}`);
				if (stored !== undefined) {
					const removal = agentRemovalSchema.parse(stored);
					if (removal.kind === 'pending' || removal.operation === 'disable')
						throw new Error('Agent removal prevents admission');
				}
				await storage.write(row.key, row.value);
			});
		},
		consumeApprovalToken: async (tokenId, expiresAtMs): Promise<ConsumeApprovalTokenResult> => {
			z.string().min(1).parse(tokenId);
			if (new TextEncoder().encode(tokenId).byteLength > maxApprovalTokenIdBytes)
				throw new RangeError('Approval token ID exceeds the UTF-8 key budget');
			z.number().finite().parse(expiresAtMs);
			return props.store.transaction(async (storage): Promise<ConsumeApprovalTokenResult> => {
				// Read the clock inside the transaction, before reading the row, exactly as on the host.
				const nowMs = props.clock.nowMs();
				const stored = await storage.read(approvalUseKey(tokenId));
				const existing = stored === undefined ? undefined : approvalUseRecordSchema.parse(stored);
				if (existing !== undefined && existing.expiresAtMs > nowMs)
					return { ok: false, reason: 'replayed' };
				const storedMeta = await storage.read(approvalUseMetaKey);
				const meta = approvalUseMetaSchema.parse(
					storedMeta === undefined ? { totalBytes: 0, count: 0 } : storedMeta,
				);
				const expiredEntries = await collectExpiredEntriesToReclaim({
					storage,
					existing,
					meta,
					nowMs,
					tokenId,
					expiresAtMs,
					cap: props.cap,
					limit: pruneBatchLimit,
				});
				const decision = decideApprovalTokenUse({
					existing,
					meta,
					expiredEntries,
					tokenId,
					expiresAtMs,
					nowMs,
					cap: props.cap,
				});
				if ('writeToken' in decision) {
					if (decision.deleteKeys.length > 0) await storage.delete(decision.deleteKeys);
					await storage.write(decision.writeToken.key, decision.writeToken.value);
					await storage.write(decision.writeExpiry.key, decision.writeExpiry.value);
					await storage.write(decision.writeMeta.key, decision.writeMeta.value);
				}
				return decision.result;
			});
		},
	};
}
