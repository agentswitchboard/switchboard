import { z } from 'zod';

import { WorkspaceAuthority as ProductionWorkspaceAuthority } from '#worker-host/durable-workspace-authority/workspace-authority';

const proofReplayMetaSchema = z.strictObject({
	totalBytes: z.number().int().nonnegative(),
	count: z.number().int().nonnegative(),
});

export class WorkspaceAuthority extends ProductionWorkspaceAuthority {
	private proofDeleteBatchSizes: number[] = [];
	private proofNowMs: number | undefined;
	private proofLimits: { readonly cap: number; readonly pruneBatchLimit: number } | undefined;
	async setClock(nowMs: number): Promise<void> {
		this.proofNowMs = nowMs;
	}
	async setLimits(limits: {
		readonly cap: number;
		readonly pruneBatchLimit: number;
	}): Promise<void> {
		this.proofLimits = limits;
	}
	protected override authorityClock(): { readonly nowMs: () => number } {
		return this.proofNowMs === undefined
			? super.authorityClock()
			: {
					nowMs: () => {
						if (this.proofNowMs === undefined)
							throw new Error('Proof clock lost after object eviction');
						return this.proofNowMs;
					},
				};
	}
	protected override authorityCap(): number {
		return this.proofLimits?.cap ?? super.authorityCap();
	}
	protected override authorityPruneBatchLimit(): number | undefined {
		return this.proofLimits?.pruneBatchLimit;
	}
	private recordStorageDeletes(
		storage: Pick<DurableObjectStorage, 'delete'>,
	): DurableObjectStorage['delete'] {
		const batchSizes = this.proofDeleteBatchSizes;
		function deleteKeys(key: string, options?: DurableObjectPutOptions): Promise<boolean>;
		function deleteKeys(keys: string[], options?: DurableObjectPutOptions): Promise<number>;
		function deleteKeys(
			keyOrKeys: string | string[],
			options?: DurableObjectPutOptions,
		): Promise<boolean | number> {
			const batchSize = Array.isArray(keyOrKeys) ? keyOrKeys.length : 1;
			batchSizes.push(batchSize);
			if (batchSize > 128)
				throw new RangeError(
					`Cloudflare Durable Object storage.delete accepts at most 128 keys (received ${batchSize})`,
				);
			return typeof keyOrKeys === 'string'
				? storage.delete(keyOrKeys, options)
				: storage.delete(keyOrKeys, options);
		}
		return deleteKeys;
	}
	protected override authorityStorage(): Pick<
		DurableObjectStorage,
		'get' | 'put' | 'delete' | 'list' | 'transaction'
	> {
		const storage = this.ctx.storage;
		return {
			get: storage.get.bind(storage),
			put: storage.put.bind(storage),
			list: storage.list.bind(storage),
			delete: this.recordStorageDeletes(storage),
			transaction: (closure) =>
				storage.transaction((transaction) =>
					closure({
						get: transaction.get.bind(transaction),
						put: transaction.put.bind(transaction),
						list: transaction.list.bind(transaction),
						delete: this.recordStorageDeletes(transaction),
						rollback: transaction.rollback.bind(transaction),
						getAlarm: transaction.getAlarm.bind(transaction),
						setAlarm: transaction.setAlarm.bind(transaction),
						deleteAlarm: transaction.deleteAlarm.bind(transaction),
					}),
				),
		};
	}
	async stats(): Promise<{
		readonly nowMs: number | undefined;
		readonly tokenCount: number;
		readonly expiryCount: number;
		readonly meta: z.infer<typeof proofReplayMetaSchema> | undefined;
		readonly deleteBatchSizes: readonly number[];
	}> {
		const tokens = await this.ctx.storage.list({ prefix: 'approval-use:' });
		const expiries = await this.ctx.storage.list({ prefix: 'approval-use-exp:' });
		return {
			nowMs: this.proofNowMs,
			tokenCount: tokens.size,
			expiryCount: expiries.size,
			meta: proofReplayMetaSchema.optional().parse(await this.ctx.storage.get('approval-use-meta')),
			deleteBatchSizes: [...this.proofDeleteBatchSizes],
		};
	}
}
interface ObjectProofBindings {
	readonly WORKSPACES: DurableObjectNamespace<WorkspaceAuthority>;
}
const controlSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('clock'),
		organizationId: z.string(),
		nowMs: z.number().finite(),
	}),
	z.strictObject({
		kind: z.literal('limits'),
		organizationId: z.string(),
		cap: z.number().positive(),
		pruneBatchLimit: z.number().int().positive(),
	}),
	z.strictObject({ kind: z.literal('stats'), organizationId: z.string() }),
	z.strictObject({
		kind: z.literal('admission'),
		organizationId: z.string(),
		agentId: z.string(),
		state: z.enum(['listed', 'removed']),
		persona: z.string().min(1).default('one'),
	}),
	z.strictObject({ kind: z.literal('listed'), organizationId: z.string(), agentId: z.string() }),
	z.strictObject({
		kind: z.literal('consume'),
		organizationId: z.string(),
		tokenId: z.string(),
		expiresAtMs: z.number(),
	}),
]);
// Test-only composition. Production exports no admission/replay HTTP endpoints.
export default {
	async fetch(request: Request, bindings: ObjectProofBindings): Promise<Response> {
		const input = controlSchema.parse(await request.json());
		const object = bindings.WORKSPACES.get(bindings.WORKSPACES.idFromName(input.organizationId));
		switch (input.kind) {
			case 'clock':
				await object.setClock(input.nowMs);
				return Response.json({ ok: true });
			case 'limits':
				await object.setLimits({ cap: input.cap, pruneBatchLimit: input.pruneBatchLimit });
				return Response.json({ ok: true });
			case 'stats':
				return Response.json(await object.stats());
			case 'admission':
				if (input.state === 'listed') await object.setMembership(input.agentId, input.persona);
				else {
					const requestId = crypto.randomUUID();
					await object.beginAgentRemoval(input.agentId, requestId, { operation: 'unlink' });
					await object.completeAgentRemoval(input.agentId, requestId, 'unlink');
				}
				return Response.json({ ok: true });
			case 'listed':
				return Response.json({ listed: (await object.readMembership(input.agentId)) !== null });
			case 'consume':
				return Response.json(await object.consumeApprovalToken(input.tokenId, input.expiresAtMs));
		}
		throw new Error('Unsupported proof control');
	},
};
