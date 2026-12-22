import {
	mcpPortalSubject,
	type McpPortalCallerTokenVerifier,
	type McpPortalCallerProof,
} from '@agent-collaboration/tool-access/contracts';
import type {
	ApprovalFinalDecision,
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
	type CentralPollDecisionReply,
	type CentralSettleOutcome,
} from '#tool-vault-core/central-portal-rpc-contracts';
import { type RootKekRing, vaultEnvironmentSchema } from '#tool-vault-core/root-kek-ring';
import { parseUpstreamToolResult } from '#tool-vault-core/upstream-tool-result-parsing';
import { constantTimeTextEqual } from '#tool-vault-core/vault-byte-encoding';
import {
	openPollCapabilityV2,
	sealPollCapabilityV2,
	pollDecisionMethod,
	type PollCapabilityPayloadV2,
} from '#tool-vault-core/vault-capability-v2-sealing';
import { createUuidV7 } from '#tool-vault-core/vault-entity-identifiers';
import type { OrgVaultAccess } from '#tool-vault-core/vault-org-session';
import {
	outboundAuditOutcome,
	type VaultOutboundDispatchResult,
	type VaultOutboundGuard,
} from '#tool-vault-core/vault-outbound-guard';
import type { VaultOutboundOutcomeV2 } from '#tool-vault-core/vault-sqlite-v2-schema';
import { normalizeAllowedHosts } from '#tool-vault-core/vault-store-port';

/**
 * The private Dispatch & Vault behind the Portal's `VaultDispatchPort` (program design §1,
 * trust boundary 2), one implementation for Cloudflare and Node:
 *
 * - **Normal calls** (`listTools`, `evaluateAndStart`) require a workspace-bound caller JWT.
 *   Without a verifier, or with a poll capability, the request stops before Central.
 * - **Continuation polls** (`pollDecision`) authenticate the sealed `poll_capability` and take
 *   `(org_id, op_id, central_poll_token)` from it alone. On Central's `armed` answer the canonical
 *   invocation is checked for workspace, armed deadline, intent digest, account generation and
 *   pinned hosts. Vault checks the deadline again after any credential unlock, immediately before
 *   calling the outbound guard, then settles the outcome with Central.
 */
export const callerAuthenticationUnavailableMessage =
	'MCP Portal caller authentication is not available.';
export const pollCapabilityNotAcceptedMessage =
	'A poll capability cannot list or start tool calls.';

const pollCapabilityTokenPrefix = 'pcv2.';

function isJsonObject(
	value: CanonicalJsonValue,
): value is { readonly [key: string]: CanonicalJsonValue } {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface VaultPortalDispatchProps {
	readonly rootKeyRing: RootKekRing | null;
	readonly vaultEnvironment: string | null;
	readonly callerTokenVerifier?: McpPortalCallerTokenVerifier;
	readonly nowMs: () => number;
	readonly central: CentralPortalRpcClient;
	readonly orgVaults: OrgVaultAccess;
	readonly outbound: VaultOutboundGuard;
}

type DispatchScope = Pick<PollCapabilityPayloadV2, 'orgId' | 'workspaceId' | 'operationId'>;
type ArmedCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

function isArmedDeadlineExpired(armedDeadline: string, nowMs: number): boolean {
	const deadlineMs = Date.parse(armedDeadline);
	return !Number.isFinite(deadlineMs) || !Number.isFinite(nowMs) || nowMs >= deadlineMs;
}

/** Check the authenticated scope and deadline before computing the invocation digest. */
async function checkArmedDispatch(
	capability: DispatchScope,
	armed: CentralArmedDispatch,
	nowMs: number,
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
	if (isArmedDeadlineExpired(armed.armedDeadline, nowMs)) {
		return { ok: false, reason: 'armed_deadline_expired' };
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

function centralRefusal(reason: string): Extract<VaultListToolsResult, { kind: 'refused' }> {
	return {
		kind: 'refused',
		code: reason === 'unauthenticated' ? 'unauthenticated' : 'invalid_request',
		message: 'MCP Portal request refused.',
	};
}
function refuseCaller(callerToken: string): Extract<VaultListToolsResult, { kind: 'refused' }> {
	return {
		kind: 'refused',
		code: 'unauthenticated',
		message: callerToken.startsWith(pollCapabilityTokenPrefix)
			? pollCapabilityNotAcceptedMessage
			: callerAuthenticationUnavailableMessage,
	};
}

export function createVaultPortalDispatch(props: VaultPortalDispatchProps): VaultDispatchPort {
	const vaultEnvironment =
		props.vaultEnvironment === null ? null : vaultEnvironmentSchema.parse(props.vaultEnvironment);
	async function settle(
		capability: DispatchScope,
		armed: CentralArmedDispatch,
		settlement: DispatchSettlement,
	): Promise<ApprovalFinalDecision> {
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
		capability: DispatchScope,
		intent: CanonicalIntent,
		outcome: VaultOutboundOutcomeV2,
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
		capability: DispatchScope,
		armed: CentralArmedDispatch,
		reason: string,
	): Promise<ApprovalFinalDecision> {
		await recordAudit(capability, canonicalIntentOfArmedDispatch(armed), 'error', null);
		await settle(capability, armed, {
			outcome: { kind: 'ambiguous', reason: 'portalDropped' },
			callerReason: `dispatch_refused:${reason}`,
		});
		return { decision: 'refused', reason: `dispatch_refused:${reason}` };
	}

	async function dispatchArmed(
		capability: DispatchScope,
		armed: CentralArmedDispatch,
	): Promise<ApprovalFinalDecision> {
		const checked = await checkArmedDispatch(capability, armed, props.nowMs());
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
		if (isArmedDeadlineExpired(armed.armedDeadline, props.nowMs())) {
			return await refuseArmed(capability, armed, 'armed_deadline_expired');
		}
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

	async function authenticateCaller(request: {
		readonly callerToken: string;
		readonly workspaceId: string;
	}): Promise<McpPortalCallerProof | null> {
		if (
			request.callerToken.startsWith(pollCapabilityTokenPrefix) ||
			props.callerTokenVerifier === undefined
		)
			return null;
		const result = await props.callerTokenVerifier.verify(request.callerToken, {
			workspaceId: request.workspaceId,
		});
		return result.kind === 'verified' ? result.proof : null;
	}
	async function finishOperation(
		scope: DispatchScope,
		answer: Exclude<CentralPollDecisionReply, { result: 'pending' }>,
	): Promise<ApprovalFinalDecision> {
		switch (answer.result) {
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
				return await dispatchArmed(scope, answer.dispatch);
			default: {
				const unhandled: never = answer;
				throw new Error(`unhandled Central decision ${JSON.stringify(unhandled)}`);
			}
		}
	}
	return {
		async listTools(request) {
			const proof = await authenticateCaller(request);
			if (proof === null) return refuseCaller(request.callerToken);
			const answer = await props.central.listTools({
				organizationId: proof.organizationId,
				workspaceId: proof.workspaceId,
				callerToken: request.callerToken,
			});
			if (answer.result === 'refused') return centralRefusal(answer.reason.kind);
			return {
				kind: 'listed',
				tools: answer.tools.flatMap((tool) =>
					isJsonObject(tool.inputSchema)
						? [
								{
									name: tool.exposedName,
									description: tool.toolName,
									inputSchema: tool.inputSchema,
								},
							]
						: [],
				),
			};
		},
		async evaluateAndStart(request): Promise<VaultEvaluateAndStartResult> {
			const proof = await authenticateCaller(request);
			if (proof === null) return refuseCaller(request.callerToken);
			// Central may return a pending operation that requires a sealed poll capability.
			if (props.rootKeyRing === null || vaultEnvironment === null) {
				return centralRefusal('root_key_ring_unavailable');
			}
			const { organizationId: orgId, workspaceId } = proof;
			const answer = await props.central.evaluateAndStart({
				organizationId: orgId,
				workspaceId,
				callerToken: request.callerToken,
				exposedToolName: request.toolName,
				arguments: request.arguments,
				operationKey: request.operationKey,
			});
			if (answer.result === 'refused') return centralRefusal(answer.reason.kind);
			if (answer.result === 'pending') {
				const sealed = await sealPollCapabilityV2({
					keyRing: props.rootKeyRing,
					vaultEnvironment,
					nowMs: props.nowMs(),
					centralExpiresAtMs: Date.parse(answer.expiresAt),
					payload: {
						orgId,
						workspaceId,
						operationId: answer.operationId,
						principal: mcpPortalSubject(proof.caller),
						centralPollToken: answer.centralPollToken,
					},
				});
				if (!sealed.ok) return centralRefusal(`poll_capability_${sealed.reason}`);
				return {
					kind: 'pending',
					operationId: answer.operationId,
					pollCapability: sealed.token,
					expiresAtMs: sealed.expiresAtMs,
				};
			}
			const operationId =
				answer.result === 'armed' ? answer.dispatch.operationId : answer.operationId;
			const final = await finishOperation({ orgId, workspaceId, operationId }, answer);
			switch (final.decision) {
				case 'completed':
					return { kind: 'completed', result: final.result };
				case 'refused':
					return centralRefusal(final.reason);
				case 'ambiguous':
					return { kind: 'ambiguous', reason: final.reason };
				case 'not_dispatched':
					return { kind: 'not_dispatched', reason: final.reason };
				default:
					return final satisfies never;
			}
		},
		pollDecision: async (request): Promise<ApprovalPollDecision> => {
			if (props.rootKeyRing === null || vaultEnvironment === null) {
				return { decision: 'refused', reason: 'poll_capability_forged' };
			}
			const opened = await openPollCapabilityV2({
				keyRing: props.rootKeyRing,
				vaultEnvironment,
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
			if (answer.result === 'pending') return { decision: 'pending' };
			return finishOperation(capability, answer);
		},
	};
}
