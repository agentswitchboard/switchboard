import { z } from 'zod';

import type { CanonicalIntent, CanonicalJsonValue } from '#tool-vault-core/canonical-intent-digest';
import { canonicalUuidV7Schema } from '#tool-vault-core/vault-entity-identifiers';

/**
 * Vault's client of Central's private MCP entry (program design §1, trust boundary 3):
 * `POST /internal/mcp-portal` with `x-central-entry: private-mcp-portal`, reached only through
 * the deployment's pinned `CENTRAL_MCP` binding (Cloudflare) or the private Central socket
 * (Node). Vault is the sole caller; the Portal never reaches Central.
 *
 * This is the Vault-side half of the `DEL-MP-1a` private RPC. Every answer is parsed here at the
 * boundary; anything Central sends that does not match is refused, never trusted.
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
const jsonObjectSchema = z.record(z.string(), canonicalJsonValueSchema);

export const canonicalIntentSchema: z.ZodType<CanonicalIntent> = z
	.object({
		workspaceId: canonicalUuidV7Schema,
		attachmentId: canonicalUuidV7Schema,
		accountId: canonicalUuidV7Schema.nullable(),
		accountGeneration: z.number().int().min(0),
		connectorUrl: z.string().min(1).max(2048),
		toolName: z.string().min(1).max(256),
		canonicalArguments: canonicalJsonValueSchema,
		backendKind: z.enum(['remote_mcp', 'saas_api']),
	})
	.strict();

const reasonSchema = z.string().min(1).max(256);

/** Central's canonical armed dispatch: the exact invocation it approved and the lease for it. */
export const centralArmedDispatchSchema = z
	.object({
		decision: z.literal('armed'),
		dispatchLeaseId: canonicalUuidV7Schema,
		intentDigest: z.string().regex(/^[0-9a-f]{64}$/u),
		canonicalInvocation: canonicalIntentSchema,
		accountGeneration: z.number().int().min(0),
		allowedHosts: z.array(z.string().min(1).max(253)).max(32),
	})
	.strict();
export type CentralArmedDispatch = z.infer<typeof centralArmedDispatchSchema>;

export const centralPollDecisionSchema = z.discriminatedUnion('decision', [
	z.object({ decision: z.literal('pending') }).strict(),
	centralArmedDispatchSchema,
	z.object({ decision: z.literal('completed'), result: jsonObjectSchema }).strict(),
	z
		.object({
			decision: z.literal('not_dispatched'),
			reason: z.enum(['declined', 'withdrawn', 'expired']),
		})
		.strict(),
	z.object({ decision: z.literal('ambiguous'), reason: reasonSchema }).strict(),
	z.object({ decision: z.literal('refused'), reason: reasonSchema }).strict(),
]);
export type CentralPollDecision = z.infer<typeof centralPollDecisionSchema>;

export interface CentralPollDecisionRequest {
	readonly orgId: string;
	readonly operationId: string;
	readonly centralPollToken: string;
}

export type CentralSettleOutcome =
	| { readonly kind: 'completed'; readonly result: { readonly [key: string]: CanonicalJsonValue } }
	| { readonly kind: 'ambiguous'; readonly reason: string };

export interface CentralSettleRequest {
	readonly orgId: string;
	readonly operationId: string;
	readonly dispatchLeaseId: string;
	readonly outcome: CentralSettleOutcome;
}

export const centralSettleResultSchema = z.discriminatedUnion('settle', [
	z.object({ settle: z.literal('settled'), state: z.enum(['completed', 'ambiguous']) }).strict(),
	z
		.object({
			settle: z.literal('refused'),
			reason: z.enum(['already_ambiguous', 'lease_mismatch', 'unknown_operation']),
		})
		.strict(),
]);
export type CentralSettleResult = z.infer<typeof centralSettleResultSchema>;

/** The private wire bodies, as Central receives them (`method` discriminates). */
export const centralPortalRpcRequestSchema = z.discriminatedUnion('method', [
	z
		.object({
			method: z.literal('PollDecision'),
			orgId: canonicalUuidV7Schema,
			operationId: canonicalUuidV7Schema,
			centralPollToken: z.string().min(1).max(512),
		})
		.strict(),
	z
		.object({
			method: z.literal('Settle'),
			orgId: canonicalUuidV7Schema,
			operationId: canonicalUuidV7Schema,
			dispatchLeaseId: canonicalUuidV7Schema,
			outcome: z.discriminatedUnion('kind', [
				z.object({ kind: z.literal('completed'), result: jsonObjectSchema }).strict(),
				z.object({ kind: z.literal('ambiguous'), reason: reasonSchema }).strict(),
			]),
		})
		.strict(),
]);
export type CentralPortalRpcRequest = z.infer<typeof centralPortalRpcRequestSchema>;

/** One request to Central over the private binding or socket. */
export type CentralPortalFetch = (request: Request) => Promise<Response>;

export class CentralPortalRpcError extends Error {
	override readonly name = 'CentralPortalRpcError';
}

export interface CentralPortalRpcClient {
	pollDecision(request: CentralPollDecisionRequest): Promise<CentralPollDecision>;
	settle(request: CentralSettleRequest): Promise<CentralSettleResult>;
}

async function callCentral<Answer>(
	fetchCentral: CentralPortalFetch,
	body: CentralPortalRpcRequest,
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
				{ method: 'PollDecision', ...request },
				centralPollDecisionSchema,
			),
		settle: async (request) =>
			await callCentral(
				fetchCentral,
				{
					method: 'Settle',
					orgId: request.orgId,
					operationId: request.operationId,
					dispatchLeaseId: request.dispatchLeaseId,
					outcome: request.outcome,
				},
				centralSettleResultSchema,
			),
	};
}
