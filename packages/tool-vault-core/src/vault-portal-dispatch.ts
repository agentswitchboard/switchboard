import type {
	ApprovalPollDecision,
	VaultDispatchPort,
	VaultEvaluateAndStartResult,
	VaultListToolsResult,
} from '@agent-collaboration/tool-host-core';

import {
	computeCanonicalIntentDigest,
	type CanonicalIntent,
	type CanonicalJsonValue,
} from '#tool-vault-core/canonical-intent-digest';
import {
	canonicalIntentOfArmedDispatch,
	type CentralArmedDispatch,
	type CentralPortalRpcClient,
	type CentralSettleOutcome,
} from '#tool-vault-core/central-portal-rpc-contracts';
import { parseUpstreamToolResult } from '#tool-vault-core/upstream-tool-result-parsing';
import { constantTimeTextEqual } from '#tool-vault-core/vault-byte-encoding';
import {
	openPollCapabilityV1,
	pollDecisionMethod,
	type PollCapabilityPayloadV1,
} from '#tool-vault-core/vault-capability-sealing';
import { createUuidV7 } from '#tool-vault-core/vault-entity-identifiers';
import type { VaultKekRing } from '#tool-vault-core/vault-kek-ring';
import type { OrgVaultAccess } from '#tool-vault-core/vault-org-session';
import {
	outboundAuditOutcome,
	type VaultOutboundDispatchResult,
	type VaultOutboundGuard,
} from '#tool-vault-core/vault-outbound-guard';
import type { VaultOutboundOutcome } from '#tool-vault-core/vault-sqlite-schema';
import { normalizeAllowedHosts } from '#tool-vault-core/vault-store-port';

/**
 * The private Dispatch & Vault behind the Portal's `VaultDispatchPort` (program design §1,
 * trust boundary 2), one implementation for Cloudflare and Node:
 *
 * - **Normal calls** (`listTools`, `evaluateAndStart`) are refused `unauthenticated` with no
 *   Central, Vault store or upstream effect until the Stage 1 `aud = "switchboard-mcp-portal"`
 *   JWT verifier ships. A poll capability is never accepted here, and no caller-supplied org is
 *   ever trusted.
 * - **Continuation polls** (`pollDecision`) authenticate the sealed `poll_capability` and take
 *   `(org_id, op_id, central_poll_token)` from it alone. On Central's `armed` answer the canonical
 *   invocation is checked (workspace, intent digest, account generation, pinned hosts) before the
 *   org's credential is unlocked; the request then leaves only through the outbound guard, and
 *   the outcome is settled with Central (`completed`, or `ambiguous` when it cannot be known).
 */
export const callerAuthenticationUnavailableMessage =
	'MCP Portal caller authentication is not available.';
export const pollCapabilityNotAcceptedMessage =
	'A poll capability cannot list or start tool calls.';

const pollCapabilityTokenPrefix = 'pcv1.';

function isJsonObject(
	value: CanonicalJsonValue,
): value is { readonly [key: string]: CanonicalJsonValue } {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface VaultPortalDispatchProps {
	readonly keyRing: VaultKekRing;
	readonly nowMs: () => number;
	readonly central: CentralPortalRpcClient;
	readonly orgVaults: OrgVaultAccess;
	readonly outbound: VaultOutboundGuard;
}

type ArmedCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Central armed exactly the operation the capability authorizes, and the digest is its own. */
async function checkArmedDispatch(
	capability: PollCapabilityPayloadV1,
	armed: CentralArmedDispatch,
): Promise<ArmedCheck> {
	if (!constantTimeTextEqual(armed.orgId, capability.orgId)) {
		return { ok: false, reason: 'org_mismatch' };
	}
	if (!constantTimeTextEqual(armed.operationId, capability.operationId)) {
		return { ok: false, reason: 'operation_mismatch' };
	}
	if (!constantTimeTextEqual(armed.workspaceId, capability.workspaceId)) {
		return { ok: false, reason: 'workspace_mismatch' };
	}
	const digest = await computeCanonicalIntentDigest(canonicalIntentOfArmedDispatch(armed));
	if (!constantTimeTextEqual(digest, armed.intentDigest)) {
		return { ok: false, reason: 'intent_digest_mismatch' };
	}
	return { ok: true };
}

/** Guard refusals that are about where the request would go: SSRF and host policy. */
const networkRefusals: ReadonlySet<string> = new Set([
	'invalid_url',
	'blocked_scheme',
	'blocked_url_credentials',
	'blocked_private_address',
	'blocked_internal_name',
	'blocked_host',
	'dns_resolution_failed',
	'private_resolved_address',
]);

interface DispatchSettlement {
	/** What Central records (`McpSettleOutcome`). */
	readonly outcome: CentralSettleOutcome;
	/** What the caller is told when the call did not complete: the specific Vault reason. */
	readonly callerReason: string;
}

function connectorHost(intent: CanonicalIntent): string {
	try {
		return new URL(intent.connectorUrl).host.toLowerCase();
	} catch {
		return 'invalid-url';
	}
}

/**
 * `McpSettledAmbiguity` for each guard result: the 45s deadline is `vaultFetchTimeout`; network,
 * SSRF, redirect, size and unreadable-answer failures are `networkError`; a refusal before any
 * request (digest, backend, identifiers) is `portalDropped`.
 */
function settlementFor(result: VaultOutboundDispatchResult, requestId: string): DispatchSettlement {
	switch (result.outcome) {
		case 'dispatched': {
			const parsed = parseUpstreamToolResult({
				status: result.status,
				contentType: result.contentType,
				body: result.body,
				requestId,
			});
			return parsed.ok
				? { outcome: { kind: 'completed', result: parsed.result }, callerReason: 'completed' }
				: { outcome: { kind: 'ambiguous', reason: 'networkError' }, callerReason: parsed.reason };
		}
		case 'refused':
			return {
				outcome: {
					kind: 'ambiguous',
					reason: networkRefusals.has(result.reason) ? 'networkError' : 'portalDropped',
				},
				callerReason: `dispatch_refused:${result.reason}`,
			};
		case 'timeout':
			return {
				outcome: { kind: 'ambiguous', reason: 'vaultFetchTimeout' },
				callerReason: 'timeout',
			};
		case 'blocked_redirect':
		case 'response_too_large':
		case 'network_error':
			return {
				outcome: { kind: 'ambiguous', reason: 'networkError' },
				callerReason: result.outcome,
			};
		default: {
			const unhandled: never = result;
			throw new Error(`unhandled outbound result ${JSON.stringify(unhandled)}`);
		}
	}
}

export function createVaultPortalDispatch(props: VaultPortalDispatchProps): VaultDispatchPort {
	function refuseCaller(callerToken: string): Extract<VaultListToolsResult, { kind: 'refused' }> {
		return {
			kind: 'refused',
			code: 'unauthenticated',
			message: callerToken.startsWith(pollCapabilityTokenPrefix)
				? pollCapabilityNotAcceptedMessage
				: callerAuthenticationUnavailableMessage,
		};
	}

	async function settle(
		capability: PollCapabilityPayloadV1,
		armed: CentralArmedDispatch,
		settlement: DispatchSettlement,
	): Promise<ApprovalPollDecision> {
		try {
			const settled = await props.central.settle({
				organizationId: capability.orgId,
				operationId: capability.operationId,
				dispatchLeaseId: armed.dispatchLeaseId,
				outcome: settlement.outcome,
			});
			if (settled.result === 'refused') {
				return { decision: 'ambiguous', reason: `settle_refused:${settled.reason.kind}` };
			}
		} catch {
			return { decision: 'ambiguous', reason: 'settle_unconfirmed' };
		}
		const { outcome } = settlement;
		return outcome.kind === 'completed' && isJsonObject(outcome.result)
			? { decision: 'completed', result: outcome.result }
			: { decision: 'ambiguous', reason: settlement.callerReason };
	}

	async function recordAudit(
		capability: PollCapabilityPayloadV1,
		intent: CanonicalIntent,
		outcome: VaultOutboundOutcome,
		httpStatus: number | null,
	): Promise<void> {
		await props.orgVaults.recordDispatchAudit(capability.orgId, {
			dispatchId: createUuidV7(props.nowMs()),
			operationId: capability.operationId,
			accountId: intent.accountId,
			workspaceId: intent.workspaceId,
			targetHost: connectorHost(intent),
			httpStatus,
			outcome,
			recordedAtMs: props.nowMs(),
		});
	}

	/**
	 * Refuses an armed dispatch before anything left Vault. E6 has no armed -> not-dispatched
	 * edge, so Central is settled `ambiguous` / `portalDropped`; the caller learns the call was
	 * refused whatever Central answers, because no upstream request was made.
	 */
	async function refuseArmed(
		capability: PollCapabilityPayloadV1,
		armed: CentralArmedDispatch,
		reason: string,
	): Promise<ApprovalPollDecision> {
		await recordAudit(capability, canonicalIntentOfArmedDispatch(armed), 'error', null);
		await settle(capability, armed, {
			outcome: { kind: 'ambiguous', reason: 'portalDropped' },
			callerReason: `dispatch_refused:${reason}`,
		});
		return { decision: 'refused', reason: `dispatch_refused:${reason}` };
	}

	async function dispatchArmed(
		capability: PollCapabilityPayloadV1,
		armed: CentralArmedDispatch,
	): Promise<ApprovalPollDecision> {
		const checked = await checkArmedDispatch(capability, armed);
		if (!checked.ok) {
			return await refuseArmed(capability, armed, checked.reason);
		}
		const intent = canonicalIntentOfArmedDispatch(armed);
		let authorization: string | null = null;
		if (intent.accountId !== null) {
			const unlocked = await props.orgVaults.unlockForArmedDispatch(capability.orgId, {
				accountId: intent.accountId,
				accountGeneration: armed.accountGeneration,
				allowedHosts: normalizeAllowedHosts(armed.allowedHosts),
				targetHost: connectorHost(intent),
			});
			if (!unlocked.ok) {
				return await refuseArmed(capability, armed, `credential_${unlocked.reason}`);
			}
			authorization = `${unlocked.credential.tokenType} ${unlocked.credential.accessToken}`;
		}
		const requestId = capability.operationId;
		const result = await props.outbound.dispatchMcpToolCall({
			intent,
			expectedIntentDigest: armed.intentDigest,
			allowedHosts: armed.allowedHosts,
			authorization,
			requestId,
		});
		await recordAudit(
			capability,
			intent,
			outboundAuditOutcome(result),
			result.outcome === 'dispatched' ||
				result.outcome === 'blocked_redirect' ||
				result.outcome === 'response_too_large'
				? result.status
				: null,
		);
		const settlement = settlementFor(result, requestId);
		const settled = await settle(capability, armed, settlement);
		return result.outcome === 'refused'
			? { decision: 'refused', reason: settlement.callerReason }
			: settled;
	}

	return {
		listTools: async (request) => refuseCaller(request.callerToken),
		evaluateAndStart: async (request): Promise<VaultEvaluateAndStartResult> =>
			refuseCaller(request.callerToken),
		pollDecision: async (request): Promise<ApprovalPollDecision> => {
			const opened = await openPollCapabilityV1({
				keyRing: props.keyRing,
				pollCapability: request.pollCapability,
				requestedMethod: pollDecisionMethod,
				operationId: request.operationId,
				workspaceId: request.workspaceId,
				claimedOrgId: null,
				nowMs: props.nowMs(),
			});
			if (!opened.ok) {
				return { decision: 'refused', reason: `poll_capability_${opened.reason}` };
			}
			const capability = opened.capability;
			const answer = await props.central.pollDecision({
				organizationId: capability.orgId,
				operationId: capability.operationId,
				centralPollToken: capability.centralPollToken,
			});
			switch (answer.result) {
				case 'pending':
					return { decision: 'pending' };
				case 'completed':
					return isJsonObject(answer.resultJson)
						? { decision: 'completed', result: answer.resultJson }
						: { decision: 'ambiguous', reason: 'completed_result_not_an_object' };
				case 'ambiguous':
					return { decision: 'ambiguous', reason: 'operation_ambiguous' };
				case 'notDispatched':
					return { decision: 'not_dispatched', reason: answer.reason };
				case 'refused':
					return { decision: 'refused', reason: answer.reason.kind };
				case 'armed':
					return await dispatchArmed(capability, answer.dispatch);
				default: {
					const unhandled: never = answer;
					throw new Error(`unhandled Central decision ${JSON.stringify(unhandled)}`);
				}
			}
		},
	};
}
