import {
	portalJsonObjectSchema,
	type ApprovalPollDecision,
	type VaultDispatchPort,
	type VaultEvaluateAndStartRequest,
	type VaultEvaluateAndStartResult,
	type VaultListToolsRequest,
	type VaultListToolsResult,
	type VaultPollDecisionRequest,
} from '@agent-collaboration/tool-host-core';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { z } from 'zod';

/**
 * Test-only Vault bridge: the `VaultDispatch` RPC contract the Portal Worker reaches over its
 * `VAULT_DISPATCH` Service Binding, answered by the persisted `tool-vault-core` Vault the test
 * runs in Node (`VAULT_PEER`). Every call is one `POST /__vault-rpc` with `{ method, request }`;
 * every reply is parsed against the port's result type. The private Vault Worker itself lives
 * in the private cloud repository. Never deployed.
 */
interface VaultRpcBridgeBindings {
	readonly VAULT_PEER: Fetcher;
}

const callerRefusalSchema = z.object({
	kind: z.literal('refused'),
	code: z.enum(['unauthenticated', 'invalid_request']),
	message: z.string(),
});

const listToolsResultSchema: z.ZodType<VaultListToolsResult> = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('listed'),
		tools: z.array(
			z.object({
				name: z.string(),
				description: z.string(),
				inputSchema: portalJsonObjectSchema,
			}),
		),
	}),
	callerRefusalSchema,
]);

const evaluateAndStartResultSchema: z.ZodType<VaultEvaluateAndStartResult> = z.discriminatedUnion(
	'kind',
	[
		z.object({ kind: z.literal('completed'), result: portalJsonObjectSchema }),
		z.object({
			kind: z.literal('pending'),
			operationId: z.string(),
			pollCapability: z.string(),
			expiresAtMs: z.number(),
		}),
		z.object({
			kind: z.literal('not_dispatched'),
			reason: z.enum(['declined', 'withdrawn', 'expired', 'superseded']),
		}),
		z.object({ kind: z.literal('ambiguous'), reason: z.string() }),
		callerRefusalSchema,
	],
);

const pollDecisionSchema: z.ZodType<ApprovalPollDecision> = z.discriminatedUnion('decision', [
	z.object({ decision: z.literal('pending') }),
	z.object({ decision: z.literal('completed'), result: portalJsonObjectSchema }),
	z.object({
		decision: z.literal('not_dispatched'),
		reason: z.enum(['declined', 'withdrawn', 'expired', 'superseded']),
	}),
	z.object({ decision: z.literal('ambiguous'), reason: z.string() }),
	z.object({ decision: z.literal('refused'), reason: z.string() }),
]);

export class VaultRpcBridge
	extends WorkerEntrypoint<VaultRpcBridgeBindings>
	implements VaultDispatchPort
{
	private async callVault<Reply>(
		method: keyof VaultDispatchPort,
		request: VaultListToolsRequest | VaultEvaluateAndStartRequest | VaultPollDecisionRequest,
		replySchema: z.ZodType<Reply>,
	): Promise<Reply> {
		const response = await this.env.VAULT_PEER.fetch('https://vault-peer.invalid/__vault-rpc', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ method, request }),
		});
		if (response.status !== 200) {
			throw new Error(`Vault peer answered ${String(response.status)}`);
		}
		return replySchema.parse(await response.json());
	}

	async listTools(request: VaultListToolsRequest): Promise<VaultListToolsResult> {
		return await this.callVault('listTools', request, listToolsResultSchema);
	}

	async evaluateAndStart(
		request: VaultEvaluateAndStartRequest,
	): Promise<VaultEvaluateAndStartResult> {
		return await this.callVault('evaluateAndStart', request, evaluateAndStartResultSchema);
	}

	async pollDecision(request: VaultPollDecisionRequest): Promise<ApprovalPollDecision> {
		return await this.callVault('pollDecision', request, pollDecisionSchema);
	}
}

export default {
	async fetch(): Promise<Response> {
		return Response.json({ error: 'not-found' }, { status: 404 });
	},
};
