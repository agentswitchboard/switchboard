import { exposedToolNameSchema, isMcpToolName } from '@agent-collaboration/tool-host-core';
import { z } from 'zod';

import { mcpScopeSchema } from '#tool-vault-core/vault-oauth-values';
import type { VaultCredentialHealthProjectionV2 } from '#tool-vault-core/vault-sqlite-v2-schema';
export { mcpScopeSchema };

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
 * spelling, and no unknown field (`deny_unknown_fields`). Caller and continuation calls have separate credentials.
 * Every reply is parsed here; anything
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

/** chrono `DateTime<Utc>`: a strict RFC 3339 date-time with an offset (`Z` on Central's output). */
const centralTimestampSchema = z.iso.datetime({ offset: true });

/*
 * The validated values below mirror `codex-router` `workspace-model::mcp_control_plane::mcp_values`
 * predicate for predicate, so Vault accepts exactly what Central can produce. `McpToolName` is
 * shared with the Portal ingress, which exposes the same names.
 */
const utf8Encoder = new TextEncoder();
const connectorUrlMaxBytes = 2048;
const pinnedHostMaxBytes = 253;
const pinnedHostLabelPattern = /^[a-z0-9-]{1,63}$/u;
const whitespaceOrControlPattern = /[\p{White_Space}\p{Cc}]/u;

/** `ConnectorUrl` (`is_connector_url`): `https://` and a non-empty authority, ≤2048 bytes, no whitespace. */
function isConnectorUrl(value: string): boolean {
	const httpsPrefix = 'https://';
	if (!value.startsWith(httpsPrefix)) return false;
	const afterScheme = value.slice(httpsPrefix.length);
	return (
		afterScheme.length > 0 &&
		!afterScheme.startsWith('/') &&
		utf8Encoder.encode(value).length <= connectorUrlMaxBytes &&
		!whitespaceOrControlPattern.test(value)
	);
}

/** `PinnedHost` (`is_pinned_host`): a lowercase DNS name of at most 253 bytes. */
function isPinnedHost(value: string): boolean {
	return (
		value.length > 0 &&
		value.length <= pinnedHostMaxBytes &&
		value
			.split('.')
			.every(
				(label) =>
					pinnedHostLabelPattern.test(label) && !label.startsWith('-') && !label.endsWith('-'),
			)
	);
}

const connectorUrlSchema = z
	.string()
	.refine(isConnectorUrl, { message: 'expected a Central ConnectorUrl' });
const mcpToolNameSchema = z
	.string()
	.refine(isMcpToolName, { message: 'expected a Central McpToolName' });
export const pinnedHostSchema = z
	.string()
	.refine(isPinnedHost, { message: 'expected a Central PinnedHost' });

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
		connectorUrl: connectorUrlSchema,
		toolName: mcpToolNameSchema,
		canonicalArguments: canonicalJsonValueSchema,
		backendKind: z.enum(centralBackendKinds),
		intentDigest: z.string().regex(/^[0-9a-f]{64}$/u),
		// `Vec<PinnedHost>`: Central sets no count bound, so Vault sets none either.
		allowedHosts: z.array(pinnedHostSchema),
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

const listToolsCallSchema = z.strictObject({
	operation: z.literal('listTools'),
	callerToken: z.string().min(1),
	workspaceId: canonicalUuidV7Schema,
});
const evaluateAndStartCallSchema = listToolsCallSchema.extend({
	operation: z.literal('evaluateAndStart'),
	exposedToolName: exposedToolNameSchema,
	arguments: canonicalJsonValueSchema,
	operationKey: canonicalUuidV7Schema.nullable().optional(),
});
export const centralCallerRequestSchema = z.strictObject({
	organizationId: canonicalUuidV7Schema,
	call: z.discriminatedUnion('operation', [listToolsCallSchema, evaluateAndStartCallSchema]),
});
export type CentralCallerRequest = z.infer<typeof centralCallerRequestSchema>;
export const centralListToolsReplySchema = z.discriminatedUnion('result', [
	z.strictObject({
		result: z.literal('tools'),
		tools: z.array(
			z.strictObject({
				exposedName: exposedToolNameSchema,
				attachmentId: canonicalUuidV7Schema,
				toolName: mcpToolNameSchema,
				inputSchema: canonicalJsonValueSchema,
				loadingMode: z.enum(['direct', 'indirect']),
			}),
		),
	}),
	z.strictObject({ result: z.literal('refused'), reason: refusalSchema }),
]);
export type CentralListToolsReply = z.infer<typeof centralListToolsReplySchema>;
export type CentralListToolsRequest = Readonly<
	Omit<z.infer<typeof listToolsCallSchema>, 'operation'> & { organizationId: string }
>;
export type CentralEvaluateAndStartRequest = Readonly<
	Omit<z.infer<typeof evaluateAndStartCallSchema>, 'operation'> & { organizationId: string }
>;
/** Evaluation and polling return the same set of operation states. */
export const centralEvaluateAndStartReplySchema = centralPollDecisionReplySchema;
export type CentralEvaluateAndStartReply = z.infer<typeof centralEvaluateAndStartReplySchema>;

/** Continuations and settlements never carry a caller JWT. */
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

export const centralAccountCredentialStates = ['active', 'degraded', 'reauthRequired'] as const;
export type CentralAccountCredentialState = (typeof centralAccountCredentialStates)[number];

export function wireCredentialStateOfVaultProjection(
	projection: VaultCredentialHealthProjectionV2,
): CentralAccountCredentialState {
	switch (projection) {
		case 'active':
			return 'active';
		case 'degraded':
			return 'degraded';
		case 'reauth_required':
			return 'reauthRequired';
		default:
			return projection satisfies never;
	}
}

const activateAccountCall = z.strictObject({
	operation: z.literal('activateAccount'),
	accountId: canonicalUuidV7Schema,
	ceremonyId: canonicalUuidV7Schema,
	expectedPriorGeneration: z.int(),
	targetGeneration: z.int(),
	providerSubject: z.string(),
	grantedScopes: z.array(mcpScopeSchema),
	pinnedHosts: z.array(pinnedHostSchema),
});
const completeDisconnectCall = z.strictObject({
	operation: z.literal('completeDisconnect'),
	accountId: canonicalUuidV7Schema,
	disconnectGeneration: z.int(),
});
const projectCredentialHealthCall = z.strictObject({
	operation: z.literal('projectCredentialHealth'),
	accountId: canonicalUuidV7Schema,
	accountGeneration: z.int(),
	credentialState: z.enum(centralAccountCredentialStates),
});

export const centralAccountRequestSchema = z.strictObject({
	organizationId: canonicalUuidV7Schema,
	call: z.discriminatedUnion('operation', [
		activateAccountCall,
		completeDisconnectCall,
		projectCredentialHealthCall,
	]),
});
export type CentralAccountRequest = z.infer<typeof centralAccountRequestSchema>;
type AccountCommand<Call extends CentralAccountRequest['call']> = Readonly<
	Omit<Call, 'operation'> & { organizationId: string }
>;
export type CentralActivateAccountRequest = AccountCommand<z.infer<typeof activateAccountCall>>;
export type CentralCompleteDisconnectRequest = AccountCommand<
	z.infer<typeof completeDisconnectCall>
>;
export type CentralProjectCredentialHealthRequest = AccountCommand<
	z.infer<typeof projectCredentialHealthCall>
>;

const accountRefusal = z.strictObject({ result: z.literal('refused'), reason: refusalSchema });
export const centralActivateAccountReplySchema = z.discriminatedUnion('result', [
	z.strictObject({
		result: z.literal('accountActivated'),
		accountId: canonicalUuidV7Schema,
		accountGeneration: z.int(),
		alreadyActivated: z.boolean(),
	}),
	accountRefusal,
]);
export const centralCompleteDisconnectReplySchema = z.discriminatedUnion('result', [
	z.strictObject({ result: z.literal('disconnectCompleted'), accountId: canonicalUuidV7Schema }),
	accountRefusal,
]);
export const centralProjectCredentialHealthReplySchema = z.discriminatedUnion('result', [
	z.strictObject({
		result: z.literal('credentialHealthProjected'),
		accountId: canonicalUuidV7Schema,
	}),
	accountRefusal,
]);
export type CentralActivateAccountReply = z.infer<typeof centralActivateAccountReplySchema>;
export type CentralCompleteDisconnectReply = z.infer<typeof centralCompleteDisconnectReplySchema>;
export type CentralProjectCredentialHealthReply = z.infer<
	typeof centralProjectCredentialHealthReplySchema
>;

export interface CentralPortalRpcClient {
	activateAccount(request: CentralActivateAccountRequest): Promise<CentralActivateAccountReply>;
	completeDisconnect(
		request: CentralCompleteDisconnectRequest,
	): Promise<CentralCompleteDisconnectReply>;
	projectCredentialHealth(
		request: CentralProjectCredentialHealthRequest,
	): Promise<CentralProjectCredentialHealthReply>;
	listTools(request: CentralListToolsRequest): Promise<CentralListToolsReply>;
	evaluateAndStart(request: CentralEvaluateAndStartRequest): Promise<CentralEvaluateAndStartReply>;
	pollDecision(request: CentralPollDecisionRequest): Promise<CentralPollDecisionReply>;
	settle(request: CentralSettleRequest): Promise<CentralSettleReply>;
}

async function callCentral<Answer>(
	fetchCentral: CentralPortalFetch,
	body: CentralPortalRequest | CentralCallerRequest | CentralAccountRequest,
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

/**
 * A reply that names an operation must name the one Vault asked about. `armed` carries its id
 * inside the dispatch, which Vault checks against the capability and then settles, so it is not
 * refused here; `refused` names no operation.
 */
function requireReplyForOperation<Reply extends CentralPollDecisionReply | CentralSettleReply>(
	reply: Reply,
	requestedOperationId: string,
): Reply {
	if ('operationId' in reply && reply.operationId !== requestedOperationId) {
		throw new CentralPortalRpcError('Central answered for another operation');
	}
	return reply;
}

export function createCentralPortalRpcClient(
	fetchCentral: CentralPortalFetch,
): CentralPortalRpcClient {
	async function callAccount<
		Reply extends
			| CentralActivateAccountReply
			| CentralCompleteDisconnectReply
			| CentralProjectCredentialHealthReply,
	>(request: CentralAccountRequest, schema: z.ZodType<Reply>): Promise<Reply> {
		const reply = await callCentral(
			fetchCentral,
			centralAccountRequestSchema.parse(request),
			schema,
		);
		if (reply.result !== 'refused' && reply.accountId !== request.call.accountId)
			throw new CentralPortalRpcError('Central answered for another account');
		return reply;
	}
	return {
		activateAccount: async ({ organizationId, ...fields }) =>
			callAccount(
				{ organizationId, call: { ...fields, operation: 'activateAccount' } },
				centralActivateAccountReplySchema,
			),
		completeDisconnect: async ({ organizationId, ...fields }) =>
			callAccount(
				{ organizationId, call: { ...fields, operation: 'completeDisconnect' } },
				centralCompleteDisconnectReplySchema,
			),
		projectCredentialHealth: async ({ organizationId, ...fields }) =>
			callAccount(
				{ organizationId, call: { ...fields, operation: 'projectCredentialHealth' } },
				centralProjectCredentialHealthReplySchema,
			),
		listTools: async ({ organizationId, callerToken, workspaceId }) =>
			callCentral(
				fetchCentral,
				centralCallerRequestSchema.parse({
					organizationId,
					call: { operation: 'listTools', callerToken, workspaceId },
				}),
				centralListToolsReplySchema,
			),
		evaluateAndStart: async ({
			organizationId,
			callerToken,
			workspaceId,
			exposedToolName,
			arguments: args,
			operationKey,
		}) =>
			callCentral(
				fetchCentral,
				centralCallerRequestSchema.parse({
					organizationId,
					call: {
						operation: 'evaluateAndStart',
						callerToken,
						workspaceId,
						exposedToolName,
						arguments: args,
						operationKey: operationKey ?? null,
					},
				}),
				centralEvaluateAndStartReplySchema,
			),
		pollDecision: async (request) =>
			requireReplyForOperation(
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
				request.operationId,
			),
		settle: async (request) =>
			requireReplyForOperation(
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
				request.operationId,
			),
	};
}
