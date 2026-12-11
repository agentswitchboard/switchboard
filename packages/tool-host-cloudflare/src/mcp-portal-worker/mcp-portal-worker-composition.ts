import {
	createRealTimeApprovalClock,
	createStatelessMcpIngress,
	type ApprovalWaitClock,
	type StatelessMcpIngress,
	type VaultDispatchPort,
} from '@agent-collaboration/tool-host-core';

/**
 * The stateless MCP `2026-07-28` Portal Worker (program design §1, trust boundary 1): the
 * `tool-host-core` ingress over the `VAULT_DISPATCH` Service Binding to the private Vault Worker
 * (`tool-vault-cloudflare`, entrypoint `VaultDispatch`). It holds no secret, no Durable Object
 * and no Central binding; the binding's RPC methods are exactly the Portal's Vault port.
 *
 * This Worker is additive: the existing `tool-host-cloudflare` entry, its `WORKSPACES` Durable
 * Object and its tests stay as they are until the Stage 1 cutover retires them.
 */
export interface McpPortalWorkerBindings {
	readonly VAULT_DISPATCH: VaultDispatchPort;
}

export interface McpPortalWorkerOptions {
	readonly clock?: ApprovalWaitClock;
	readonly heartbeatIntervalMs?: number;
	readonly pollIntervalMs?: number;
}

export function createMcpPortalWorkerIngress(
	bindings: McpPortalWorkerBindings,
	options: McpPortalWorkerOptions = {},
): StatelessMcpIngress {
	return createStatelessMcpIngress({
		vault: bindings.VAULT_DISPATCH,
		clock: options.clock ?? createRealTimeApprovalClock(),
		...(options.heartbeatIntervalMs === undefined
			? {}
			: { heartbeatIntervalMs: options.heartbeatIntervalMs }),
		...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs }),
	});
}
