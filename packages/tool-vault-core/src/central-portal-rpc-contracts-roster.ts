/**
 * Canonical TypeScript contract for Central's read-only POST /internal/organization-roster.
 * The request reuses x-central-entry: private-mcp-portal and has no authorization header
 * or caller JWT. Central must expose it only on a private binding or socket and refuse
 * public ingress. The injected fetchCentral owns timeouts and AbortSignal deadlines.
 */
import { z } from 'zod';

import {
	centralEntryHeaderName,
	centralEntryHeaderValue,
	type CentralPortalFetch,
	CentralPortalRpcError,
} from '#tool-vault-core/central-portal-rpc-contracts-transport';
import { canonicalUuidV7Schema } from '#tool-vault-core/vault-entity-identifiers';

export const centralOrganizationRosterPath = '/internal/organization-roster';
export const centralOrganizationRosterMaxPageLimit = 25;
export const centralOrganizationRosterCursorMaxBytes = 512;
export const centralOrganizationRosterCursorPattern = /^[A-Za-z0-9._~+/=-]+$/u;
// Every allowed character occupies exactly one UTF-8 byte.
export const centralOrganizationRosterCursorSchema = z
	.string()
	.min(1)
	.max(centralOrganizationRosterCursorMaxBytes)
	.regex(centralOrganizationRosterCursorPattern);

export const centralOrganizationExistsRequestSchema = z.strictObject({
	operation: z.literal('organizationExists'),
	organizationId: canonicalUuidV7Schema,
});
export const centralListOrganizationIdsPageRequestSchema = z.strictObject({
	operation: z.literal('listOrganizationIdsPage'),
	cursor: centralOrganizationRosterCursorSchema.nullable(),
	limit: z.int().min(1).max(centralOrganizationRosterMaxPageLimit),
});
export const centralOrganizationRosterRequestSchema = z.discriminatedUnion('operation', [
	centralOrganizationExistsRequestSchema,
	centralListOrganizationIdsPageRequestSchema,
]);
export type CentralOrganizationRosterRequest = z.infer<
	typeof centralOrganizationRosterRequestSchema
>;
export type CentralOrganizationExistsRequest = Readonly<
	Omit<z.infer<typeof centralOrganizationExistsRequestSchema>, 'operation'>
>;
export type CentralListOrganizationIdsPageRequest = Readonly<
	Omit<z.infer<typeof centralListOrganizationIdsPageRequestSchema>, 'operation'>
>;

export const centralOrganizationExistsReplySchema = z.strictObject({
	result: z.literal('organizationExists'),
	organizationId: canonicalUuidV7Schema,
	exists: z.boolean(),
});
export type CentralOrganizationExistsReply = z.infer<typeof centralOrganizationExistsReplySchema>;

export const centralOrganizationIdsPageReplySchema = z.strictObject({
	result: z.literal('organizationIdsPage'),
	organizationIds: z
		.array(canonicalUuidV7Schema)
		.max(centralOrganizationRosterMaxPageLimit)
		.refine((ids) => new Set(ids).size === ids.length, {
			message: 'expected distinct organizationIds within a roster page',
		})
		.readonly(),
	nextCursor: centralOrganizationRosterCursorSchema.nullable(),
});
export type CentralOrganizationIdsPageReply = z.infer<typeof centralOrganizationIdsPageReplySchema>;
export const centralOrganizationRosterReplySchema = z.discriminatedUnion('result', [
	centralOrganizationExistsReplySchema,
	centralOrganizationIdsPageReplySchema,
]);
export type CentralOrganizationRosterReply = z.infer<typeof centralOrganizationRosterReplySchema>;

export type CentralOrganizationRosterReplyViolation =
	| 'invalid_contract'
	| 'organization_mismatch'
	| 'page_limit_exceeded'
	| 'cursor_did_not_advance';

type RosterReplyCheck<Reply> =
	| { readonly ok: true; readonly reply: Reply }
	| { readonly ok: false; readonly reason: CentralOrganizationRosterReplyViolation };

export function parseCentralOrganizationExistsReplyForRequest(
	request: CentralOrganizationExistsRequest,
	payload: unknown,
): RosterReplyCheck<CentralOrganizationExistsReply> {
	const sent = centralOrganizationExistsRequestSchema.safeParse({
		operation: 'organizationExists',
		...request,
	});
	if (!sent.success) return { ok: false, reason: 'invalid_contract' };
	const parsed = centralOrganizationExistsReplySchema.safeParse(payload);
	if (!parsed.success) return { ok: false, reason: 'invalid_contract' };
	if (parsed.data.organizationId !== sent.data.organizationId)
		return { ok: false, reason: 'organization_mismatch' };
	return { ok: true, reply: parsed.data };
}

export function parseCentralOrganizationIdsPageReplyForRequest(
	request: CentralListOrganizationIdsPageRequest,
	payload: unknown,
): RosterReplyCheck<CentralOrganizationIdsPageReply> {
	const sent = centralListOrganizationIdsPageRequestSchema.safeParse({
		operation: 'listOrganizationIdsPage',
		...request,
	});
	if (!sent.success) return { ok: false, reason: 'invalid_contract' };
	const parsed = centralOrganizationIdsPageReplySchema.safeParse(payload);
	if (!parsed.success) return { ok: false, reason: 'invalid_contract' };
	if (parsed.data.organizationIds.length > sent.data.limit)
		return { ok: false, reason: 'page_limit_exceeded' };
	if (parsed.data.nextCursor !== null && parsed.data.nextCursor === sent.data.cursor)
		return { ok: false, reason: 'cursor_did_not_advance' };
	return { ok: true, reply: parsed.data };
}

export interface CentralOrganizationRosterClient {
	organizationExists(
		request: CentralOrganizationExistsRequest,
	): Promise<CentralOrganizationExistsReply>;
	listOrganizationIdsPage(
		request: CentralListOrganizationIdsPageRequest,
	): Promise<CentralOrganizationIdsPageReply>;
}

function requireRosterReply<Reply>(checked: RosterReplyCheck<Reply>): Reply {
	if (!checked.ok)
		throw new CentralPortalRpcError(`Invalid Central roster reply: ${checked.reason}`);
	return checked.reply;
}

export function createCentralOrganizationRosterClient(
	fetchCentral: CentralPortalFetch,
): CentralOrganizationRosterClient {
	async function postRosterRequest(request: CentralOrganizationRosterRequest): Promise<unknown> {
		const response = await fetchCentral(
			new Request(`https://central.internal${centralOrganizationRosterPath}`, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					[centralEntryHeaderName]: centralEntryHeaderValue,
				},
				redirect: 'manual',
				body: JSON.stringify(request),
			}),
		);
		if (response.status !== 200) {
			await response.body?.cancel().catch(() => undefined);
			throw new CentralPortalRpcError(`Central answered ${String(response.status)}`);
		}
		try {
			return await response.json();
		} catch {
			throw new CentralPortalRpcError('Central answered with malformed JSON');
		}
	}
	return {
		async organizationExists(request): Promise<CentralOrganizationExistsReply> {
			const sent = centralOrganizationExistsRequestSchema.parse({
				operation: 'organizationExists',
				...request,
			});
			const payload = await postRosterRequest(sent);
			return requireRosterReply(parseCentralOrganizationExistsReplyForRequest(sent, payload));
		},
		async listOrganizationIdsPage(request): Promise<CentralOrganizationIdsPageReply> {
			const sent = centralListOrganizationIdsPageRequestSchema.parse({
				operation: 'listOrganizationIdsPage',
				...request,
			});
			const payload = await postRosterRequest(sent);
			return requireRosterReply(parseCentralOrganizationIdsPageReplyForRequest(sent, payload));
		},
	};
}
