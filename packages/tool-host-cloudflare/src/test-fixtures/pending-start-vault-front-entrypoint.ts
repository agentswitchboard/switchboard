import type {
	ApprovalPollDecision,
	VaultDispatchPort,
	VaultEvaluateAndStartRequest,
	VaultEvaluateAndStartResult,
	VaultListToolsRequest,
	VaultListToolsResult,
	VaultPollDecisionRequest,
} from '@agent-collaboration/tool-host-core';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { z } from 'zod';

/**
 * Test-only Vault front: the one controlled seam of the composed approval-wait proof. Before
 * Stage 1 the real Vault refuses every caller-token start (B1), so no real start can reach
 * `pending`. This front answers `evaluateAndStart` from the test's start plan (a pending
 * operation whose poll capability the test sealed with the Vault's own test key) and forwards
 * `listTools` and every `pollDecision` unchanged to the real `VaultDispatch` Service Binding.
 */
interface VaultFrontBindings {
	readonly REAL_VAULT: VaultDispatchPort;
	readonly START_PLAN: Fetcher;
}

const plannedStartSchema = z.object({
	kind: z.literal('pending'),
	operationId: z.string(),
	pollCapability: z.string(),
	expiresAtMs: z.number(),
});

export class PendingStartVaultFront
	extends WorkerEntrypoint<VaultFrontBindings>
	implements VaultDispatchPort
{
	async listTools(request: VaultListToolsRequest): Promise<VaultListToolsResult> {
		return await this.env.REAL_VAULT.listTools(request);
	}

	async evaluateAndStart(
		request: VaultEvaluateAndStartRequest,
	): Promise<VaultEvaluateAndStartResult> {
		const response = await this.env.START_PLAN.fetch('https://start-plan.invalid/start', {
			method: 'POST',
			body: JSON.stringify({ toolName: request.toolName, arguments: request.arguments }),
		});
		return plannedStartSchema.parse(await response.json());
	}

	async pollDecision(request: VaultPollDecisionRequest): Promise<ApprovalPollDecision> {
		return await this.env.REAL_VAULT.pollDecision(request);
	}
}

export default {
	async fetch(): Promise<Response> {
		return Response.json({ error: 'not-found' }, { status: 404 });
	},
};
