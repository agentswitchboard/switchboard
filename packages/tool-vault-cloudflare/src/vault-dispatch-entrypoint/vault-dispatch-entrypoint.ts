import type {
	ApprovalPollDecision,
	VaultDispatchPort,
	VaultEvaluateAndStartRequest,
	VaultEvaluateAndStartResult,
	VaultListToolsRequest,
	VaultListToolsResult,
	VaultPollDecisionRequest,
} from '@agent-collaboration/tool-host-core';
import {
	createCentralPortalRpcClient,
	createVaultOutboundGuard,
	createVaultPortalDispatch,
	parseVaultKekRing,
	type OrgVaultAccess,
} from '@agent-collaboration/tool-vault-core';
import { WorkerEntrypoint } from 'cloudflare:workers';

import type { OrgVaultDO } from '#vault-worker/org-vault-durable-object/org-vault-durable-object';
import { createDnsJsonHostResolution } from '#vault-worker/outbound-dispatch/dns-json-host-resolution';

/**
 * The `VAULT_DISPATCH` Service Binding entrypoint: the Portal Worker's only way into the Vault.
 * Each call composes the shared Vault dispatch core over this Worker's bindings: the pinned
 * `CENTRAL_MCP` Service Binding, the `ORG_VAULT` namespace addressed by the org id the poll
 * capability authenticated, and the outbound guard over `fetch`.
 */
export interface VaultWorkerBindings {
	readonly MCP_VAULT_KEKS: string;
	readonly CENTRAL_MCP: Fetcher;
	readonly ORG_VAULT: DurableObjectNamespace<OrgVaultDO>;
}

function orgVaultAccess(namespace: DurableObjectNamespace<OrgVaultDO>): OrgVaultAccess {
	const stubFor = (orgId: string): DurableObjectStub<OrgVaultDO> =>
		namespace.get(namespace.idFromName(orgId));
	return {
		unlockForArmedDispatch: async (orgId, target) =>
			await stubFor(orgId).unlockForArmedDispatch(orgId, target),
		recordDispatchAudit: async (orgId, record) =>
			await stubFor(orgId).recordDispatchAudit(orgId, record),
	};
}

export function createWorkerVaultDispatch(bindings: VaultWorkerBindings): VaultDispatchPort {
	const parsed = parseVaultKekRing(bindings.MCP_VAULT_KEKS);
	if (!parsed.ok) {
		throw new Error('MCP_VAULT_KEKS is not a usable key ring');
	}
	return createVaultPortalDispatch({
		keyRing: parsed.keyRing,
		nowMs: () => Date.now(),
		central: createCentralPortalRpcClient(
			async (request) => await bindings.CENTRAL_MCP.fetch(request),
		),
		orgVaults: orgVaultAccess(bindings.ORG_VAULT),
		outbound: createVaultOutboundGuard({
			fetch: async (url, init) =>
				await fetch(url, {
					method: init.method,
					headers: init.headers,
					body: init.body,
					redirect: init.redirect,
					signal: init.signal,
				}),
			resolveHostAddresses: createDnsJsonHostResolution(async (request) => await fetch(request)),
		}),
	});
}

export class VaultDispatch
	extends WorkerEntrypoint<VaultWorkerBindings>
	implements VaultDispatchPort
{
	async listTools(request: VaultListToolsRequest): Promise<VaultListToolsResult> {
		return await createWorkerVaultDispatch(this.env).listTools(request);
	}

	async evaluateAndStart(
		request: VaultEvaluateAndStartRequest,
	): Promise<VaultEvaluateAndStartResult> {
		return await createWorkerVaultDispatch(this.env).evaluateAndStart(request);
	}

	async pollDecision(request: VaultPollDecisionRequest): Promise<ApprovalPollDecision> {
		return await createWorkerVaultDispatch(this.env).pollDecision(request);
	}
}
