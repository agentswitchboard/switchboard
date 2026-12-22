import { z } from 'zod';

import {
	derivePlatformSealingKey,
	rootKeyRefSchema,
	decodeCanonicalBase64Url,
	vaultEnvironmentSchema,
	type RootKekRing,
} from '#tool-vault-core/root-kek-ring';
import {
	constantTimeTextEqual,
	decodeUtf8,
	encodeBase64Url,
	encodeUtf8,
	randomBytes,
	sha512Hex,
} from '#tool-vault-core/vault-byte-encoding';
import {
	encodeOAuthStateCapabilityAad,
	encodePollCapabilityAad,
} from '#tool-vault-core/vault-canonical-aad';
import {
	canonicalUuidV7Schema,
	isCanonicalUuidV7,
	invalidEntityIdentifier,
	areCanonicalUuidV7s,
} from '#tool-vault-core/vault-entity-identifiers';

export const MAX_OAUTH_STATE_LIFETIME_MS = 900_000;
export const MAX_POLL_CAPABILITY_LIFETIME_MS = 86_400_000;
export const pollDecisionMethod = 'pollDecision' as const;
export async function computeOAuthStateDigest(sealedState: string): Promise<string> {
	return await sha512Hex(encodeUtf8(sealedState));
}
const timestamp = z.number().int().nonnegative();
export const oauthStatePayloadV2Schema = z
	.strictObject({
		orgId: canonicalUuidV7Schema,
		personId: canonicalUuidV7Schema,
		connectorId: canonicalUuidV7Schema,
		accountId: canonicalUuidV7Schema,
		ceremonyId: canonicalUuidV7Schema,
		expectedPriorGeneration: z.number().int().nonnegative(),
		targetGeneration: z.number().int().positive(),
		expiresAtMs: timestamp,
	})
	.refine((payload) => payload.targetGeneration === payload.expectedPriorGeneration + 1);
export type OAuthStatePayloadV2 = z.infer<typeof oauthStatePayloadV2Schema>;
const pollRequestSchema = z.strictObject({
	orgId: canonicalUuidV7Schema,
	workspaceId: canonicalUuidV7Schema,
	operationId: canonicalUuidV7Schema,
	principal: z.string().min(1).max(256),
	centralPollToken: z.string().min(1).max(512),
});
export const pollCapabilityPayloadV2Schema = pollRequestSchema.extend({
	expiresAtMs: timestamp,
	method: z.literal(pollDecisionMethod),
});
export type PollCapabilityPayloadV2 = z.infer<typeof pollCapabilityPayloadV2Schema>;

const profiles = {
	osv2: { purpose: 'platform-cap/oauth-state/v2', aad: encodeOAuthStateCapabilityAad },
	pcv2: { purpose: 'platform-cap/poll/v2', aad: encodePollCapabilityAad },
} as const;
interface Context {
	readonly keyRing: RootKekRing;
	readonly vaultEnvironment: string;
	readonly nowMs: number;
}
interface SealContext extends Context {
	readonly rootKeyRef?: string;
}
type SealResult =
	| { readonly ok: true; readonly token: string; readonly expiresAtMs: number }
	| { readonly ok: false; readonly reason: 'invalid_expiry' | 'root_key_not_active' | 'malformed' };
type OpenFailure = {
	readonly ok: false;
	readonly reason: 'unknown_root_key' | 'forged' | 'expired' | 'invalid_identifier';
};
const forged = { ok: false, reason: 'forged' } as const;
const invalidExpiry = { ok: false, reason: 'invalid_expiry' } as const;
async function seal(
	props: SealContext,
	tag: keyof typeof profiles,
	payload: OAuthStatePayloadV2 | PollCapabilityPayloadV2,
): Promise<SealResult> {
	const { keyRing, vaultEnvironment, rootKeyRef = keyRing.activeRootKeyRef } = props;
	const entry = keyRing.keys.find((candidate) => candidate.rootKeyRef === rootKeyRef);
	if (!entry || rootKeyRef !== keyRing.activeRootKeyRef || entry.deactivatedAt !== undefined)
		return { ok: false, reason: 'root_key_not_active' };
	if (
		!vaultEnvironmentSchema.safeParse(vaultEnvironment).success ||
		!rootKeyRefSchema.safeParse(rootKeyRef).success
	)
		return { ok: false, reason: 'malformed' };
	const profile = profiles[tag];
	const iv = randomBytes(12);
	const key = await derivePlatformSealingKey(entry, profile.purpose, vaultEnvironment);
	const additionalData = profile.aad({ rootKeyRef, vaultEnvironment });
	const plaintext = encodeUtf8(JSON.stringify(payload));
	try {
		const ciphertext = new Uint8Array(
			await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, plaintext),
		);
		return {
			ok: true,
			token: [
				tag,
				encodeBase64Url(encodeUtf8(rootKeyRef)),
				encodeBase64Url(iv),
				encodeBase64Url(ciphertext),
			].join('.'),
			expiresAtMs: payload.expiresAtMs,
		};
	} finally {
		plaintext.fill(0);
	}
}
async function openToken(
	props: Context,
	expected: keyof typeof profiles,
	token: string,
): Promise<OpenFailure | { ok: true; json: unknown }> {
	const parts = token.split('.');
	const [tag, refText, ivText, cipherText] = parts;
	if (
		parts.length !== 4 ||
		tag !== expected ||
		!refText ||
		!ivText ||
		!cipherText ||
		!timestamp.safeParse(props.nowMs).success
	)
		return forged;
	const ref = decodeCanonicalBase64Url(refText);
	const rootKeyRef = ref && decodeUtf8(ref);
	const iv = decodeCanonicalBase64Url(ivText);
	const ciphertext = decodeCanonicalBase64Url(cipherText);
	if (
		!rootKeyRef ||
		!rootKeyRefSchema.safeParse(rootKeyRef).success ||
		encodeBase64Url(encodeUtf8(rootKeyRef)) !== refText ||
		iv?.length !== 12 ||
		!ciphertext ||
		ciphertext.length < 16
	)
		return forged;
	const entry = props.keyRing.keys.find((candidate) => candidate.rootKeyRef === rootKeyRef);
	if (!entry) return { ok: false, reason: 'unknown_root_key' };
	const { vaultEnvironment } = props;
	const profile = profiles[expected];
	try {
		const key = await derivePlatformSealingKey(entry, profile.purpose, vaultEnvironment);
		const additionalData = profile.aad({ rootKeyRef, vaultEnvironment });
		const plaintext = new Uint8Array(
			await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, ciphertext),
		);
		try {
			return { ok: true, json: JSON.parse(decodeUtf8(plaintext) ?? '') };
		} finally {
			plaintext.fill(0);
		}
	} catch {
		return forged;
	}
}

export async function sealOAuthStateV2(
	props: SealContext & { readonly payload: OAuthStatePayloadV2 },
): Promise<SealResult> {
	const parsed = oauthStatePayloadV2Schema.safeParse(props.payload);
	if (!parsed.success) return { ok: false, reason: 'malformed' };
	const ttl = parsed.data.expiresAtMs - props.nowMs;
	if (!timestamp.safeParse(props.nowMs).success || ttl <= 0 || ttl > MAX_OAUTH_STATE_LIFETIME_MS)
		return invalidExpiry;
	return await seal(props, 'osv2', parsed.data);
}
export async function sealPollCapabilityV2(
	props: SealContext & {
		readonly payload: z.infer<typeof pollRequestSchema>;
		readonly centralExpiresAtMs: number;
	},
): Promise<SealResult> {
	const { nowMs, centralExpiresAtMs } = props;
	if (
		!timestamp.safeParse(nowMs).success ||
		!timestamp.safeParse(centralExpiresAtMs).success ||
		centralExpiresAtMs <= nowMs
	)
		return invalidExpiry;
	const expiresAtMs = Math.min(centralExpiresAtMs, nowMs + MAX_POLL_CAPABILITY_LIFETIME_MS);
	const parsed = pollCapabilityPayloadV2Schema.safeParse({
		...props.payload,
		expiresAtMs,
		method: pollDecisionMethod,
	});
	return parsed.success
		? await seal(props, 'pcv2', parsed.data)
		: { ok: false, reason: 'malformed' };
}
export type OpenOAuthStateV2Result = Awaited<ReturnType<typeof openOAuthStateV2>>;
export async function openOAuthStateV2(
	props: Context & { readonly sealedState: string; readonly sessionPersonId: string },
): Promise<
	| OpenFailure
	| { ok: false; reason: 'person_mismatch' }
	| { ok: true; state: OAuthStatePayloadV2; stateDigest: string }
> {
	if (!isCanonicalUuidV7(props.sessionPersonId)) return invalidEntityIdentifier;
	const opened = await openToken(props, 'osv2', props.sealedState);
	if (!opened.ok) return opened;
	const parsed = oauthStatePayloadV2Schema.safeParse(opened.json);
	if (!parsed.success) return forged;
	if (!constantTimeTextEqual(parsed.data.personId, props.sessionPersonId))
		return { ok: false, reason: 'person_mismatch' };
	if (props.nowMs >= parsed.data.expiresAtMs) return { ok: false, reason: 'expired' };
	return {
		ok: true,
		state: parsed.data,
		stateDigest: await computeOAuthStateDigest(props.sealedState),
	};
}
interface OpenPollProps extends Context {
	readonly requestedMethod: string;
	readonly operationId: string;
	readonly workspaceId: string;
	readonly claimedOrgId: string | null;
	readonly pollCapability: string;
}
export async function openPollCapabilityV2(props: OpenPollProps): Promise<
	| OpenFailure
	| {
			ok: false;
			reason: 'wrong_method' | 'operation_mismatch' | 'workspace_mismatch' | 'org_mismatch';
	  }
	| { ok: true; capability: PollCapabilityPayloadV2 }
> {
	if (props.requestedMethod !== pollDecisionMethod) return { ok: false, reason: 'wrong_method' };
	if (!areCanonicalUuidV7s([props.operationId, props.workspaceId, props.claimedOrgId]))
		return invalidEntityIdentifier;
	const opened = await openToken(props, 'pcv2', props.pollCapability);
	if (!opened.ok) return opened;
	const parsed = pollCapabilityPayloadV2Schema.safeParse(opened.json);
	if (!parsed.success) return forged;
	const capability = parsed.data;
	if (!constantTimeTextEqual(capability.operationId, props.operationId))
		return { ok: false, reason: 'operation_mismatch' };
	if (!constantTimeTextEqual(capability.workspaceId, props.workspaceId))
		return { ok: false, reason: 'workspace_mismatch' };
	if (props.claimedOrgId !== null && !constantTimeTextEqual(capability.orgId, props.claimedOrgId))
		return { ok: false, reason: 'org_mismatch' };
	if (props.nowMs >= capability.expiresAtMs) return { ok: false, reason: 'expired' };
	return { ok: true, capability };
}
