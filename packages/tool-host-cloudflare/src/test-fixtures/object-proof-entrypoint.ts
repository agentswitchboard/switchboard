import { z } from 'zod';

import { WorkspaceAuthority as ProductionWorkspaceAuthority } from '#worker-host/durable-workspace-authority/workspace-authority';

const proofReplayMetaSchema = z.strictObject({
	totalBytes: z.number().int().nonnegative(),
	count: z.number().int().nonnegative(),
});

export class WorkspaceAuthority extends ProductionWorkspaceAuthority {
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
	async stats(): Promise<{
		readonly nowMs: number | undefined;
		readonly tokenCount: number;
		readonly expiryCount: number;
		readonly meta: z.infer<typeof proofReplayMetaSchema> | undefined;
	}> {
		const tokens = await this.ctx.storage.list({ prefix: 'approval-use:' });
		const expiries = await this.ctx.storage.list({ prefix: 'approval-use-exp:' });
		return {
			nowMs: this.proofNowMs,
			tokenCount: tokens.size,
			expiryCount: expiries.size,
			meta: proofReplayMetaSchema.optional().parse(await this.ctx.storage.get('approval-use-meta')),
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
