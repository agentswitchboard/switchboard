import { z } from 'zod';

import { decodeUtf8, encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';
import { canonicalUuidV7Schema } from '#tool-vault-core/vault-entity-identifiers';
import { mcpScopeSchema } from '#tool-vault-core/vault-oauth-values';

/**
 * The plaintext sealed inside a `vault_credentials` envelope: the tokens plus an authenticated
 * copy of the identity the credential belongs to. Before any token is released the store checks
 * this copy against the row's SQL hints and the caller's dispatch target (spec E9), so editing a
 * hint column, or moving a row, never redirects a token.
 */
export const vaultCredentialPayloadSchema = z
	.object({
		orgId: canonicalUuidV7Schema,
		accountId: canonicalUuidV7Schema,
		connectorId: canonicalUuidV7Schema,
		grantedScopes: z.array(mcpScopeSchema),
		accountGeneration: z.number().int().min(1),
		ownerPersonId: canonicalUuidV7Schema.nullable(),
		providerSubject: z.string().min(1),
		allowedHosts: z.array(z.string().min(1)).min(1),
		tokenType: z.string().min(1),
		accessToken: z.string().min(1),
		refreshToken: z.string().min(1).nullable(),
		accessExpiresAtMs: z.number().int().min(0).nullable(),
	})
	.strict();
export type VaultCredentialPayload = z.infer<typeof vaultCredentialPayloadSchema>;

/** What an OAuth exchange or refresh supplies; the store adds the org, connector, account and generation. */
export type VaultCredentialMaterial = Omit<
	VaultCredentialPayload,
	'orgId' | 'accountId' | 'accountGeneration' | 'connectorId'
>;

export function encodeVaultCredentialPayload(
	payload: VaultCredentialPayload,
): Uint8Array<ArrayBuffer> {
	return encodeUtf8(JSON.stringify(vaultCredentialPayloadSchema.parse(payload)));
}

export function decodeVaultCredentialPayload(plaintext: Uint8Array): VaultCredentialPayload | null {
	const text = decodeUtf8(plaintext);
	if (text === null) {
		return null;
	}
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return null;
	}
	const parsed = vaultCredentialPayloadSchema.safeParse(json);
	return parsed.success ? parsed.data : null;
}
