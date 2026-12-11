import { z } from 'zod';

import {
	constantTimeTextEqual,
	decodeBase64Url,
	decodeUtf8,
	encodeBase64Url,
	encodeUtf8,
	randomBytes,
	sha256Hex,
} from '#tool-vault-core/vault-byte-encoding';
import {
	canonicalUuidV7Schema,
	isCanonicalUuidV7,
} from '#tool-vault-core/vault-entity-identifiers';
import {
	derivePurposeSealingKey,
	findVaultKek,
	type VaultKekRing,
	type VaultSealingPurpose,
} from '#tool-vault-core/vault-kek-ring';

/**
 * AEAD-sealed values the Vault hands out and later accepts back without storing them:
 *
 * - OAuth callback `state` (`HKDF(MCP_VAULT_KEKS, "oauth-state/v1")`): opened only by Vault,
 *   bound to the ceremony and to the person whose Switchboard session must finish it.
 * - Poll capabilities (`HKDF(MCP_VAULT_KEKS, "poll/v1")`): let the untrusted Portal keep polling
 *   one pending operation past its caller's 300s JWT. They authorize `pollDecision` for exactly
 *   one `operation_id` and never `EvaluateAndStart`.
 *
 * Token layout: `<tag>.<kek_gen>.<base64url iv>.<base64url ciphertext>`, AAD `<purpose>|<kek_gen>`.
 */
const tokenTagByPurpose: Readonly<Record<VaultSealingPurpose, string>> = {
	'oauth-state/v1': 'osv1',
	'poll/v1': 'pcv1',
};

/** Non-entity identifiers (the verified caller principal) stay bounded opaque strings. */
const opaqueIdentifierSchema = z.string().min(1).max(256);

export const oauthStatePayloadV1Schema = z
	.object({
		orgId: canonicalUuidV7Schema,
		personId: canonicalUuidV7Schema,
		connectorId: canonicalUuidV7Schema,
		accountId: canonicalUuidV7Schema,
		ceremonyId: canonicalUuidV7Schema,
		expectedPriorGeneration: z.number().int().min(0),
		targetGeneration: z.number().int().min(1),
		expiresAtMs: z.number().int().min(0),
	})
	.strict()
	.refine((payload) => payload.targetGeneration === payload.expectedPriorGeneration + 1, {
		message: 'targetGeneration must be expectedPriorGeneration + 1',
	});
export type OAuthStatePayloadV1 = z.infer<typeof oauthStatePayloadV1Schema>;

export const pollDecisionMethod = 'pollDecision';

export const pollCapabilityPayloadV1Schema = z
	.object({
		orgId: canonicalUuidV7Schema,
		workspaceId: canonicalUuidV7Schema,
		operationId: canonicalUuidV7Schema,
		principal: opaqueIdentifierSchema,
		centralPollToken: z.string().min(1).max(512),
		expiresAtMs: z.number().int().min(0),
		method: z.literal(pollDecisionMethod),
	})
	.strict();
export type PollCapabilityPayloadV1 = z.infer<typeof pollCapabilityPayloadV1Schema>;

type OpenedToken =
	| { readonly ok: true; readonly json: unknown }
	| { readonly ok: false; readonly reason: 'forged' | 'unknown_key_generation' };

function additionalData(purpose: VaultSealingPurpose, kekGen: number): Uint8Array<ArrayBuffer> {
	return encodeUtf8(`${purpose}|${kekGen}`);
}

async function sealToken(
	keyRing: VaultKekRing,
	purpose: VaultSealingPurpose,
	payload: object,
): Promise<string> {
	const kek = keyRing.writeKey;
	const iv = randomBytes(12);
	const ciphertext = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv, additionalData: additionalData(purpose, kek.kekGen) },
			await derivePurposeSealingKey(kek, purpose),
			encodeUtf8(JSON.stringify(payload)),
		),
	);
	return `${tokenTagByPurpose[purpose]}.${kek.kekGen}.${encodeBase64Url(iv)}.${encodeBase64Url(ciphertext)}`;
}

async function openToken(
	keyRing: VaultKekRing,
	purpose: VaultSealingPurpose,
	token: string,
): Promise<OpenedToken> {
	const parts = token.split('.');
	const [tag, generationText, ivText, ciphertextText] = parts;
	if (
		parts.length !== 4 ||
		tag !== tokenTagByPurpose[purpose] ||
		generationText === undefined ||
		!/^[1-9][0-9]{0,9}$/u.test(generationText)
	) {
		return { ok: false, reason: 'forged' };
	}
	const kekGen = Number(generationText);
	const kek = findVaultKek(keyRing, kekGen);
	if (kek === null) {
		return { ok: false, reason: 'unknown_key_generation' };
	}
	const iv = decodeBase64Url(ivText ?? '');
	const ciphertext = decodeBase64Url(ciphertextText ?? '');
	if (iv?.byteLength !== 12 || ciphertext === null) {
		return { ok: false, reason: 'forged' };
	}
	let plaintext: Uint8Array;
	try {
		plaintext = new Uint8Array(
			await crypto.subtle.decrypt(
				{ name: 'AES-GCM', iv, additionalData: additionalData(purpose, kekGen) },
				await derivePurposeSealingKey(kek, purpose),
				ciphertext,
			),
		);
	} catch {
		return { ok: false, reason: 'forged' };
	}
	const text = decodeUtf8(plaintext);
	if (text === null) {
		return { ok: false, reason: 'forged' };
	}
	try {
		return { ok: true, json: JSON.parse(text) };
	} catch {
		return { ok: false, reason: 'forged' };
	}
}

/** SHA-256 of the sealed state text; stored as `vault_oauth_ceremonies.state_digest`. */
export async function computeOAuthStateDigest(sealedState: string): Promise<string> {
	return await sha256Hex(encodeUtf8(sealedState));
}

export async function sealOAuthStateV1(
	keyRing: VaultKekRing,
	payload: OAuthStatePayloadV1,
): Promise<string> {
	return await sealToken(keyRing, 'oauth-state/v1', oauthStatePayloadV1Schema.parse(payload));
}

export interface OpenOAuthStateProps {
	readonly keyRing: VaultKekRing;
	readonly sealedState: string;
	/** The person the callback's live Switchboard session cookie belongs to. */
	readonly sessionPersonId: string;
	readonly nowMs: number;
}

export type OpenOAuthStateResult =
	| { readonly ok: true; readonly state: OAuthStatePayloadV1; readonly stateDigest: string }
	| {
			readonly ok: false;
			readonly reason:
				| 'invalid_identifier'
				| 'forged'
				| 'unknown_key_generation'
				| 'person_mismatch'
				| 'expired';
	  };

/**
 * Opens callback state before any org is addressed. Single use is enforced by the ceremony
 * row (`state_digest` + `consumed_at`), not here; see `consumeOAuthCeremony`.
 */
export async function openOAuthStateV1(props: OpenOAuthStateProps): Promise<OpenOAuthStateResult> {
	if (!isCanonicalUuidV7(props.sessionPersonId)) {
		return { ok: false, reason: 'invalid_identifier' };
	}
	const opened = await openToken(props.keyRing, 'oauth-state/v1', props.sealedState);
	if (!opened.ok) {
		return opened;
	}
	const parsed = oauthStatePayloadV1Schema.safeParse(opened.json);
	if (!parsed.success) {
		return { ok: false, reason: 'forged' };
	}
	if (!constantTimeTextEqual(parsed.data.personId, props.sessionPersonId)) {
		return { ok: false, reason: 'person_mismatch' };
	}
	if (props.nowMs >= parsed.data.expiresAtMs) {
		return { ok: false, reason: 'expired' };
	}
	return {
		ok: true,
		state: parsed.data,
		stateDigest: await computeOAuthStateDigest(props.sealedState),
	};
}

export async function sealPollCapabilityV1(
	keyRing: VaultKekRing,
	payload: Omit<PollCapabilityPayloadV1, 'method'>,
): Promise<string> {
	return await sealToken(
		keyRing,
		'poll/v1',
		pollCapabilityPayloadV1Schema.parse({ ...payload, method: pollDecisionMethod }),
	);
}

export interface OpenPollCapabilityProps {
	readonly keyRing: VaultKekRing;
	readonly pollCapability: string;
	/** The Portal's requested method; anything but `pollDecision` is refused. */
	readonly requestedMethod: string;
	/** The operation the Portal asks about; it must be exactly the sealed one. */
	readonly operationId: string;
	/** The Portal route's workspace; it must be exactly the sealed one. */
	readonly workspaceId: string;
	/** An org the caller asserts, if any; the sealed org always wins and a mismatch is refused. */
	readonly claimedOrgId: string | null;
	readonly nowMs: number;
}

export type OpenPollCapabilityResult =
	| { readonly ok: true; readonly capability: PollCapabilityPayloadV1 }
	| {
			readonly ok: false;
			readonly reason:
				| 'wrong_method'
				| 'invalid_identifier'
				| 'forged'
				| 'unknown_key_generation'
				| 'operation_mismatch'
				| 'workspace_mismatch'
				| 'org_mismatch'
				| 'expired';
	  };

/** Authenticates a poll capability and derives the org, operation and Central poll token from it. */
export async function openPollCapabilityV1(
	props: OpenPollCapabilityProps,
): Promise<OpenPollCapabilityResult> {
	if (props.requestedMethod !== pollDecisionMethod) {
		return { ok: false, reason: 'wrong_method' };
	}
	if (
		!isCanonicalUuidV7(props.operationId) ||
		!isCanonicalUuidV7(props.workspaceId) ||
		(props.claimedOrgId !== null && !isCanonicalUuidV7(props.claimedOrgId))
	) {
		return { ok: false, reason: 'invalid_identifier' };
	}
	const opened = await openToken(props.keyRing, 'poll/v1', props.pollCapability);
	if (!opened.ok) {
		return opened;
	}
	const parsed = pollCapabilityPayloadV1Schema.safeParse(opened.json);
	if (!parsed.success) {
		return { ok: false, reason: 'forged' };
	}
	const capability = parsed.data;
	if (!constantTimeTextEqual(capability.operationId, props.operationId)) {
		return { ok: false, reason: 'operation_mismatch' };
	}
	if (!constantTimeTextEqual(capability.workspaceId, props.workspaceId)) {
		return { ok: false, reason: 'workspace_mismatch' };
	}
	if (props.claimedOrgId !== null && !constantTimeTextEqual(capability.orgId, props.claimedOrgId)) {
		return { ok: false, reason: 'org_mismatch' };
	}
	if (props.nowMs >= capability.expiresAtMs) {
		return { ok: false, reason: 'expired' };
	}
	return { ok: true, capability };
}
