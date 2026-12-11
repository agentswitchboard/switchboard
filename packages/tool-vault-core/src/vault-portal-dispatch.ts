import type {
	ApprovalPollDecision,
	VaultDispatchPort,
	VaultEvaluateAndStartResult,
	VaultListToolsResult,
} from '@agent-collaboration/tool-host-core';

import {
	computeCanonicalIntentDigest,
	type CanonicalIntent,
} from '#tool-vault-core/canonical-intent-digest';
import type {
	CentralArmedDispatch,
	CentralPortalRpcClient,
	CentralSettleOutcome,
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

export interface VaultPortalDispatchProps {
	readonly keyRing: VaultKekRing;
	readonly nowMs: () => number;
	readonly central: CentralPortalRpcClient;
	readonly orgVaults: OrgVaultAccess;
	readonly outbound: VaultOutboundGuard;
}

type ArmedCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

async function checkArmedDispatch(
	capability: PollCapabilityPayloadV1,
	armed: CentralArmedDispatch,
): Promise<ArmedCheck> {
	const intent = armed.canonicalInvocation;
	if (!constantTimeTextEqual(intent.workspaceId, capability.workspaceId)) {
		return { ok: false, reason: 'workspace_mismatch' };
	}
	if (intent.accountGeneration !== armed.accountGeneration) {
		return { ok: false, reason: 'account_generation_mismatch' };
	}
	const digest = await computeCanonicalIntentDigest(intent);
	if (!constantTimeTextEqual(digest, armed.intentDigest)) {
		return { ok: false, reason: 'intent_digest_mismatch' };
	}
	return { ok: true };
}

function connectorHost(intent: CanonicalIntent): string {
	try {
		return new URL(intent.connectorUrl).host.toLowerCase();
	} catch {
		return 'invalid-url';
	}
}

function settleOutcomeFor(
	result: VaultOutboundDispatchResult,
	requestId: string,
): CentralSettleOutcome {
	switch (result.outcome) {
		case 'dispatched': {
			const parsed = parseUpstreamToolResult({
				status: result.status,
				contentType: result.contentType,
				body: result.body,
				requestId,
			});
			return parsed.ok
				? { kind: 'completed', result: parsed.result }
				: { kind: 'ambiguous', reason: parsed.reason };
		}
		case 'refused':
			return { kind: 'ambiguous', reason: `not_dispatched:${result.reason}` };
		case 'blocked_redirect':
		case 'response_too_large':
		case 'timeout':
		case 'network_error':
			return { kind: 'ambiguous', reason: result.outcome };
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
		outcome: CentralSettleOutcome,
	): Promise<ApprovalPollDecision> {
		try {
			const settled = await props.central.settle({
				orgId: capability.orgId,
				operationId: capability.operationId,
				dispatchLeaseId: armed.dispatchLeaseId,
				outcome,
			});
			if (settled.settle === 'refused') {
				return { decision: 'ambiguous', reason: `settle_refused:${settled.reason}` };
			}
		} catch {
			return { decision: 'ambiguous', reason: 'settle_unconfirmed' };
		}
		return outcome.kind === 'completed'
			? { decision: 'completed', result: outcome.result }
			: { decision: 'ambiguous', reason: outcome.reason };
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
	 * edge, so Central is settled `ambiguous` with a `not_dispatched:` reason; the caller learns the
	 * call was refused whatever Central answers, because no upstream request was made.
	 */
	async function refuseArmed(
		capability: PollCapabilityPayloadV1,
		armed: CentralArmedDispatch,
		reason: string,
	): Promise<ApprovalPollDecision> {
		await recordAudit(capability, armed.canonicalInvocation, 'error', null);
		await settle(capability, armed, { kind: 'ambiguous', reason: `not_dispatched:${reason}` });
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
		const intent = armed.canonicalInvocation;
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
		const settled = await settle(capability, armed, settleOutcomeFor(result, requestId));
		return result.outcome === 'refused'
			? { decision: 'refused', reason: `dispatch_refused:${result.reason}` }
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
				orgId: capability.orgId,
				operationId: capability.operationId,
				centralPollToken: capability.centralPollToken,
			});
			switch (answer.decision) {
				case 'pending':
				case 'completed':
				case 'not_dispatched':
				case 'ambiguous':
				case 'refused':
					return answer;
				case 'armed':
					return await dispatchArmed(capability, answer);
				default: {
					const unhandled: never = answer;
					throw new Error(`unhandled Central decision ${JSON.stringify(unhandled)}`);
				}
			}
		},
	};
}
