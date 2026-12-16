import type { ConsumeApprovalTokenResult } from '@agent-collaboration/tool-engine/mcp-gateway';
import { createWorkspaceAuthority, type AgentRemoval } from '@agent-collaboration/tool-host-core';
import { DurableObject } from 'cloudflare:workers';

import { workerApprovalUsesBytes } from '#worker-host/worker-limits';

const maxCloudflareDeleteBatchKeys = 128;

async function deleteStorageKeys(
	storage: Pick<DurableObjectStorage, 'delete'>,
	keyOrKeys: string | readonly string[],
): Promise<void> {
	const keys = typeof keyOrKeys === 'string' ? [keyOrKeys] : keyOrKeys;
	const chunks: string[][] = [];
	for (let offset = 0; offset < keys.length; offset += maxCloudflareDeleteBatchKeys)
		chunks.push(keys.slice(offset, offset + maxCloudflareDeleteBatchKeys));
	await Promise.all(chunks.map((chunk) => storage.delete(chunk)));
}

/** Workspace membership and replay authority. No tool calls, streams or credentials live here. */
export class WorkspaceAuthority extends DurableObject {
	protected authorityClock(): { readonly nowMs: () => number } {
		return { nowMs: () => Date.now() };
	}
	protected authorityCap(): number {
		return workerApprovalUsesBytes;
	}
	protected authorityPruneBatchLimit(): number | undefined {
		return undefined;
	}
	protected authorityStorage(): Pick<
		DurableObjectStorage,
		'get' | 'put' | 'delete' | 'list' | 'transaction'
	> {
		return this.ctx.storage;
	}
	#authority(): ReturnType<typeof createWorkspaceAuthority> {
		const pruneBatchLimit = this.authorityPruneBatchLimit();
		const storage = this.authorityStorage();
		return createWorkspaceAuthority({
			clock: this.authorityClock(),
			cap: this.authorityCap(),
			...(pruneBatchLimit === undefined ? {} : { pruneBatchLimit }),
			store: {
				read: (key) => storage.get(key),
				write: (key, value) => storage.put(key, value),
				delete: (keys) => deleteStorageKeys(storage, keys),
				list: (options) => storage.list(options),
				// Pruning, budget accounting and first-use admission commit together.
				transaction: (decide) =>
					storage.transaction((transaction) =>
						decide({
							read: (key) => transaction.get(key),
							write: (key, value) => transaction.put(key, value),
							delete: (keys) => deleteStorageKeys(transaction, keys),
							list: (options) => transaction.list(options),
						}),
					),
			},
		});
	}

	async readMembership(clientId: string): Promise<{ readonly persona: string } | null> {
		return this.#authority().readMembership(clientId);
	}
	async setMembership(clientId: string, persona: string): Promise<void> {
		await this.#authority().setMembership(clientId, persona);
	}
	async readAgentRemoval(clientId: string): Promise<AgentRemoval | null> {
		return this.#authority().readAgentRemoval(clientId);
	}
	async beginAgentRemoval(
		clientId: string,
		requestId: string,
		intent: Parameters<ReturnType<typeof createWorkspaceAuthority>['beginAgentRemoval']>[2],
	): Promise<AgentRemoval> {
		return this.#authority().beginAgentRemoval(clientId, requestId, intent);
	}
	async completeAgentRemoval(
		clientId: string,
		requestId: string,
		operation: AgentRemoval['operation'],
	): Promise<void> {
		await this.#authority().completeAgentRemoval(clientId, requestId, operation);
	}

	async consumeApprovalToken(
		tokenId: string,
		expiresAtMs: number,
	): Promise<ConsumeApprovalTokenResult> {
		return this.#authority().consumeApprovalToken(tokenId, expiresAtMs);
	}
}
