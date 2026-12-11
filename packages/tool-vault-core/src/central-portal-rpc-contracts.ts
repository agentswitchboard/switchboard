import { z } from 'zod';

import type {
	CanonicalIntent,
	CanonicalJsonValue,
	McpBackendKind,
} from '#tool-vault-core/canonical-intent-digest';
import { canonicalUuidV7Schema } from '#tool-vault-core/vault-entity-identifiers';

/**
 * Vault's client of Central's private MCP entry (program design §1, trust boundary 3):
 * `POST /internal/mcp-portal` with `x-central-entry: private-mcp-portal`, reached only through
 * the deployment's pinned `CENTRAL_MCP` binding (Cloudflare) or the private Central socket
 * (Node). Vault is the sole caller; the Portal never reaches Central.
 *
 * The wire mirrors `codex-router` `central-link-protocol::mcp_control_plane_rpc`
 * (`McpPortalRequest`, `McpPortalOp`, `McpPortalReply`, `ArmedDispatch`, `McpPortalRefusal`):
 * camelCase fields, `operation`/`result`/`kind` tags, closed codes in their camelCase wire
 * spelling, and no unknown field (`deny_unknown_fields`). This module models the two calls Vault
 * makes in this slice, `pollDecision` and `settleOperation`. Every reply is parsed here; anything
 * outside the contract is refused, never trusted.
 */
export const centralMcpPortalPath = '/internal/mcp-portal';
export const centralEntryHeaderName = 'x-central-entry';
export const centralEntryHeaderValue = 'private-mcp-portal';

const canonicalJsonValueSchema: z.ZodType<CanonicalJsonValue> = z.lazy(() =>
	z.union([
		z.null(),
		z.boolean(),
		z.number(),
		z.string(),
		z.array(canonicalJsonValueSchema),
		z.record(z.string(), canonicalJsonValueSchema),
	]),
);

/** chrono `DateTime<Utc>`: an RFC 3339 instant. */
const centralTimestampSchema = z
	.string()
	.min(1)
	.refine((text) => Number.isFinite(Date.parse(text)), { message: 'expected an RFC 3339 instant' });

/** `McpBackendKind` on the wire (camelCase); the digest uses the stored spelling instead. */
export const centralBackendKinds = ['remoteMcp', 'saasApi'] as const;
export type CentralBackendKind = (typeof centralBackendKinds)[number];

const storedBackendKindByWire: Readonly<Record<CentralBackendKind, McpBackendKind>> = {
	remoteMcp: 'remote_mcp',
	saasApi: 'saas_api',
};

/** `McpNotDispatchedReason`. */
export const centralNotDispatchedReasons = [
	'declined',
	'withdrawn',
	'expired',
	'superseded',
] as const;

/** `McpSettledAmbiguity`: why Vault settled an armed dispatch as ambiguous. */
export const centralSettledAmbiguities = [
	'vaultFetchTimeout',
	'portalDropped',
	'networkError',
] as const;
export type CentralSettledAmbiguity = (typeof centralSettledAmbiguities)[number];

/** `McpPortalRefusal` kinds. */
export const centralPortalRefusalKinds = [
	'unauthenticated',
	'notPermitted',
	'unknownTool',
	'denied',
	'accountUnavailable',
	'retryableUnavailable',
	'operationConflict',
	'alreadyConsumed',
	'staleAdmission',
	'alreadyAmbiguous',
	'wrongToken',
	'operationNotFound',
	'notArmed',
	'resultTooLarge',
	'staleOrCancelledCeremony',
	'staleDisconnectCompletion',
	'accountNotFound',
	'invalidArguments',
] as const;
export type CentralPortalRefusalKind = (typeof centralPortalRefusalKinds)[number];

const refusalSchema = z.object({ kind: z.enum(centralPortalRefusalKinds) }).strict();

/** `ArmedDispatch`: the canonical payload Central armed; Vault recomputes its digest. */
export const centralArmedDispatchSchema = z
	.object({
		orgId: z.string().min(1).max(128),
		workspaceId: canonicalUuidV7Schema,
		operationId: canonicalUuidV7Schema,
		dispatchLeaseId: canonicalUuidV7Schema,
		armedDeadline: centralTimestampSchema,
		attachmentId: canonicalUuidV7Schema,
		accountId: canonicalUuidV7Schema.nullable(),
		accountGeneration: z.number().int().min(0),
		connectorUrl: z.string().min(1).max(2048),
		toolName: z.string().min(1).max(256),
		canonicalArguments: canonicalJsonValueSchema,
		backendKind: z.enum(centralBackendKinds),
		intentDigest: z.string().regex(/^[0-9a-f]{64}$/u),
		allowedHosts: z.array(z.string().min(1).max(253)).max(32),
	})
	.strict();
export type CentralArmedDispatch = z.infer<typeof centralArmedDispatchSchema>;

/** The eight digest fields of an armed dispatch, with the backend kind in its stored spelling. */
export function canonicalIntentOfArmedDispatch(dispatch: CentralArmedDispatch): CanonicalIntent {
	return {
		workspaceId: dispatch.workspaceId,
		attachmentId: dispatch.attachmentId,
		accountId: dispatch.accountId,
		accountGeneration: dispatch.accountGeneration,
		connectorUrl: dispatch.connectorUrl,
		toolName: dispatch.toolName,
		canonicalArguments: dispatch.canonicalArguments,
		backendKind: storedBackendKindByWire[dispatch.backendKind],
	};
}

/** The `McpPortalReply` variants a `pollDecision` call can answer with. */
export const centralPollDecisionReplySchema = z.discriminatedUnion('result', [
	z
		.object({
			result: z.literal('pending'),
			operationId: canonicalUuidV7Schema,
			approvalId: canonicalUuidV7Schema,
			centralPollToken: z.string().min(1).max(512),
			expiresAt: centralTimestampSchema,
		})
		.strict(),
	z.object({ result: z.literal('armed'), dispatch: centralArmedDispatchSchema }).strict(),
	z
		.object({
			result: z.literal('completed'),
			operationId: canonicalUuidV7Schema,
			resultJson: canonicalJsonValueSchema,
		})
		.strict(),
	z.object({ result: z.literal('ambiguous'), operationId: canonicalUuidV7Schema }).strict(),
	z
		.object({
			result: z.literal('notDispatched'),
			operationId: canonicalUuidV7Schema,
			reason: z.enum(centralNotDispatchedReasons),
		})
		.strict(),
	z.object({ result: z.literal('refused'), reason: refusalSchema }).strict(),
]);
export type CentralPollDecisionReply = z.infer<typeof centralPollDecisionReplySchema>;

/** The `McpPortalReply` variants a `settleOperation` call can answer with. */
export const centralSettleReplySchema = z.discriminatedUnion('result', [
	z.object({ result: z.literal('settled'), operationId: canonicalUuidV7Schema }).strict(),
	z.object({ result: z.literal('refused'), reason: refusalSchema }).strict(),
]);
export type CentralSettleReply = z.infer<typeof centralSettleReplySchema>;

/** `McpSettleOutcome`. */
const settleOutcomeSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('completed'), result: canonicalJsonValueSchema }).strict(),
	z.object({ kind: z.literal('ambiguous'), reason: z.enum(centralSettledAmbiguities) }).strict(),
]);
export type CentralSettleOutcome = z.infer<typeof settleOutcomeSchema>;

/** `McpPortalRequest` for the calls Vault makes, as Central receives them. */
export const centralPortalRequestSchema = z
	.object({
		organizationId: z.string().min(1).max(128),
		call: z.discriminatedUnion('operation', [
			z
				.object({
					operation: z.literal('pollDecision'),
					operationId: canonicalUuidV7Schema,
					centralPollToken: z.string().min(1).max(512),
				})
				.strict(),
			z
				.object({
					operation: z.literal('settleOperation'),
					operationId: canonicalUuidV7Schema,
					dispatchLeaseId: canonicalUuidV7Schema,
					outcome: settleOutcomeSchema,
				})
				.strict(),
		]),
	})
	.strict();
export type CentralPortalRequest = z.infer<typeof centralPortalRequestSchema>;

export interface CentralPollDecisionRequest {
	readonly organizationId: string;
	readonly operationId: string;
	readonly centralPollToken: string;
}

export interface CentralSettleRequest {
	readonly organizationId: string;
	readonly operationId: string;
	readonly dispatchLeaseId: string;
	readonly outcome: CentralSettleOutcome;
}

/** One request to Central over the private binding or socket. */
export type CentralPortalFetch = (request: Request) => Promise<Response>;

export class CentralPortalRpcError extends Error {
	override readonly name = 'CentralPortalRpcError';
}

export interface CentralPortalRpcClient {
	pollDecision(request: CentralPollDecisionRequest): Promise<CentralPollDecisionReply>;
	settle(request: CentralSettleRequest): Promise<CentralSettleReply>;
}

async function callCentral<Answer>(
	fetchCentral: CentralPortalFetch,
	body: CentralPortalRequest,
	answerSchema: z.ZodType<Answer>,
): Promise<Answer> {
	const response = await fetchCentral(
		new Request(`https://central.internal${centralMcpPortalPath}`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				[centralEntryHeaderName]: centralEntryHeaderValue,
			},
			body: JSON.stringify(body),
		}),
	);
	if (response.status !== 200) {
		await response.body?.cancel();
		throw new CentralPortalRpcError(`Central answered ${String(response.status)}`);
	}
	let json: unknown;
	try {
		json = await response.json();
	} catch {
		throw new CentralPortalRpcError('Central answered with malformed JSON');
	}
	const parsed = answerSchema.safeParse(json);
	if (!parsed.success) {
		throw new CentralPortalRpcError('Central answered outside the private RPC contract');
	}
	return parsed.data;
}

export function createCentralPortalRpcClient(
	fetchCentral: CentralPortalFetch,
): CentralPortalRpcClient {
	return {
		pollDecision: async (request) =>
			await callCentral(
				fetchCentral,
				{
					organizationId: request.organizationId,
					call: {
						operation: 'pollDecision',
						operationId: request.operationId,
						centralPollToken: request.centralPollToken,
					},
				},
				centralPollDecisionReplySchema,
			),
		settle: async (request) =>
			await callCentral(
				fetchCentral,
				{
					organizationId: request.organizationId,
					call: {
						operation: 'settleOperation',
						operationId: request.operationId,
						dispatchLeaseId: request.dispatchLeaseId,
						outcome: request.outcome,
					},
				},
				centralSettleReplySchema,
			),
	};
}
