import type {
	ApprovalNotDispatchedReason,
	ApprovalPollDecision,
	ApprovalWaitJsonObject,
} from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';

/**
 * The one port the stateless MCP Portal crosses for every privileged operation (program design
 * §1, trust boundary 1 -> 2). The Portal holds no secret, no Durable Object and no Central
 * binding: it forwards the caller's raw bearer token on normal calls and the Vault-sealed
 * `poll_capability` on approval polls, and relays only what the private Vault answers.
 *
 * Cloudflare composes this port from the `VAULT_DISPATCH` Service Binding; Node composes it
 * in-process. Both run the same Vault dispatch core, so the Portal cannot tell them apart.
 */

/** One upstream tool as the Portal exposes it: `<attachment_alias>__<tool_name>`. */
export interface PortalToolDescriptor {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: ApprovalWaitJsonObject;
}

/** Why the Vault refused a caller-token call. No variant carries caller or credential text. */
export type VaultCallerRefusalCode = 'unauthenticated' | 'invalid_request';

export interface VaultCallerRefusal {
	readonly kind: 'refused';
	readonly code: VaultCallerRefusalCode;
	/** A fixed explanation chosen by the Vault; never echoes request input. */
	readonly message: string;
}

export interface VaultListToolsRequest {
	readonly workspaceId: string;
	/** The caller's raw bearer token, forwarded unread. */
	readonly callerToken: string;
}

export type VaultListToolsResult =
	| { readonly kind: 'listed'; readonly tools: readonly PortalToolDescriptor[] }
	| VaultCallerRefusal;

export interface VaultEvaluateAndStartRequest {
	readonly workspaceId: string;
	readonly callerToken: string;
	/** The exposed `<alias>__<tool>` name the caller invoked. */
	readonly toolName: string;
	readonly arguments: ApprovalWaitJsonObject;
	/** A Router's UUIDv7 envelope `operation_key`, when the caller sent one. */
	readonly operationKey: string | null;
}

export type VaultEvaluateAndStartResult =
	| { readonly kind: 'completed'; readonly result: ApprovalWaitJsonObject }
	| {
			readonly kind: 'pending';
			readonly operationId: string;
			/** Opaque Vault-sealed capability; the Portal keeps it inside this one request. */
			readonly pollCapability: string;
			readonly expiresAtMs: number;
	  }
	| { readonly kind: 'not_dispatched'; readonly reason: ApprovalNotDispatchedReason }
	| { readonly kind: 'ambiguous'; readonly reason: string }
	| VaultCallerRefusal;

export interface VaultPollDecisionRequest {
	readonly workspaceId: string;
	readonly operationId: string;
	readonly pollCapability: string;
}

export interface VaultDispatchPort {
	listTools(request: VaultListToolsRequest): Promise<VaultListToolsResult>;
	evaluateAndStart(request: VaultEvaluateAndStartRequest): Promise<VaultEvaluateAndStartResult>;
	pollDecision(request: VaultPollDecisionRequest): Promise<ApprovalPollDecision>;
}
