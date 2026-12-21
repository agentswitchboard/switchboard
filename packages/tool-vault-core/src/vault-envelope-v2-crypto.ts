import type { ResolvedOrgKey } from '#tool-vault-core/org-key-resolver';
import {
	deriveVaultAesKey,
	orgKeyGenerationSchema,
	vaultEnvironmentSchema,
} from '#tool-vault-core/root-kek-ring';
import {
	concatenateBytes,
	copyBytes,
	encodeUtf8,
	randomBytes,
} from '#tool-vault-core/vault-byte-encoding';
import { encodeCredPayloadAad, encodeDekWrapAad } from '#tool-vault-core/vault-canonical-aad';

type Bytes = Uint8Array<ArrayBuffer>;
export interface PackedVaultEnvelopeV2 {
	readonly version: 2;
	readonly orgKeyGeneration: number;
	readonly orgKeyId: string;
	readonly wrapIv: Bytes;
	readonly wrappedDek: Bytes;
	readonly dataIv: Bytes;
	readonly ciphertext: Bytes;
}
interface WrapBinding {
	readonly orgId: string;
	readonly vaultEnvironment: string;
	readonly rowId: string;
}
export interface VaultEnvelopeBindingV2 extends WrapBinding {
	readonly rowGeneration: number;
	readonly rowVersion: number;
}
export type UnsupportedEnvelopeVersion = {
	readonly ok: false;
	readonly reason: 'unsupported_version';
};
type Refusal =
	| UnsupportedEnvelopeVersion
	| {
			readonly ok: false;
			readonly reason: 'malformed' | 'authentication_failed' | 'unknown_key_generation';
	  };
const malformed = { ok: false, reason: 'malformed' } as const;
const authenticationFailed = { ok: false, reason: 'authentication_failed' } as const;

export function packVaultEnvelopeV2(fields: PackedVaultEnvelopeV2): Bytes {
	const { orgKeyGeneration, orgKeyId, wrapIv, wrappedDek, dataIv, ciphertext } = fields;
	const id = encodeUtf8(orgKeyId);
	if (
		fields.version !== 2 ||
		!orgKeyId.isWellFormed() ||
		id.length < 1 ||
		id.length > 64 ||
		wrapIv.length !== 12 ||
		wrappedDek.length !== 48 ||
		dataIv.length !== 12 ||
		ciphertext.length < 16
	)
		throw new RangeError('Malformed v2 envelope');
	const prefix = new Uint8Array(6);
	prefix[0] = 2;
	new DataView(prefix.buffer).setUint32(1, orgKeyGenerationSchema.parse(orgKeyGeneration));
	prefix[5] = id.length;
	return concatenateBytes([prefix, id, wrapIv, wrappedDek, dataIv, ciphertext]);
}

export function unpackVaultEnvelopeV2(packed: Uint8Array): PackedVaultEnvelopeV2 | null {
	const length = packed[5];
	if (
		packed[0] !== 2 ||
		length === undefined ||
		length === 0 ||
		length > 64 ||
		packed.length < 94 + length
	)
		return null;
	const orgKeyGeneration = new DataView(packed.buffer, packed.byteOffset, packed.length).getUint32(
		1,
	);
	if (!orgKeyGeneration) return null;
	const end = 6 + length;
	let orgKeyId: string;
	try {
		orgKeyId = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
			packed.subarray(6, end),
		);
	} catch {
		return null;
	}
	return {
		version: 2,
		orgKeyGeneration,
		orgKeyId,
		wrapIv: copyBytes(packed.subarray(end, end + 12)),
		wrappedDek: copyBytes(packed.subarray(end + 12, end + 60)),
		dataIv: copyBytes(packed.subarray(end + 60, end + 72)),
		ciphertext: copyBytes(packed.subarray(end + 72)),
	};
}

export function parseVaultEnvelopeV2(
	packed: Uint8Array,
):
	| UnsupportedEnvelopeVersion
	| typeof malformed
	| { readonly ok: true; readonly fields: PackedVaultEnvelopeV2 } {
	if (packed[0] === 1) return { ok: false, reason: 'unsupported_version' };
	const fields = unpackVaultEnvelopeV2(packed);
	return fields ? { ok: true, fields } : malformed;
}

async function wrapKey(orgKey: ResolvedOrgKey, binding: WrapBinding): Promise<CryptoKey> {
	const { vaultEnvironment, orgId } = binding;
	vaultEnvironmentSchema.parse(vaultEnvironment);
	return await deriveVaultAesKey(
		orgKey.hkdfBaseKey,
		'switchboard-mcp-vault/org-hkdf-sha512/v2',
		`org-dek-wrap/v2|${vaultEnvironment}|${orgId}|${orgKey.orgKeyId}|${orgKey.orgKeyGeneration}`,
	);
}
async function wrapDek(
	orgKey: ResolvedOrgKey,
	binding: WrapBinding,
	dek: Bytes,
): Promise<Pick<PackedVaultEnvelopeV2, 'orgKeyGeneration' | 'orgKeyId' | 'wrapIv' | 'wrappedDek'>> {
	const wrapIv = randomBytes(12);
	const { orgKeyGeneration, orgKeyId } = orgKey;
	const additionalData = encodeDekWrapAad({ ...binding, orgKeyGeneration, orgKeyId });
	const wrappedDek = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv: wrapIv, additionalData },
			await wrapKey(orgKey, binding),
			dek,
		),
	);
	return { orgKeyGeneration, orgKeyId, wrapIv, wrappedDek };
}
async function unwrapDek(
	orgKey: ResolvedOrgKey,
	binding: WrapBinding,
	envelopeBytes: Uint8Array,
): Promise<Refusal | { ok: true; fields: PackedVaultEnvelopeV2; dek: Bytes }> {
	const parsed = parseVaultEnvelopeV2(envelopeBytes);
	if (!parsed.ok) return parsed;
	const { fields } = parsed;
	if (fields.orgKeyGeneration !== orgKey.orgKeyGeneration)
		return { ok: false, reason: 'unknown_key_generation' };
	if (fields.orgKeyId !== orgKey.orgKeyId) return authenticationFailed;
	try {
		const additionalData = encodeDekWrapAad({
			...binding,
			orgKeyGeneration: fields.orgKeyGeneration,
			orgKeyId: fields.orgKeyId,
		});
		const dek = new Uint8Array(
			await crypto.subtle.decrypt(
				{ name: 'AES-GCM', iv: fields.wrapIv, additionalData },
				await wrapKey(orgKey, binding),
				fields.wrappedDek,
			),
		);
		return { ok: true, fields, dek };
	} catch {
		return authenticationFailed;
	}
}
export async function sealVaultEnvelopeV2(props: {
	readonly orgKey: ResolvedOrgKey;
	readonly binding: VaultEnvelopeBindingV2;
	readonly plaintext: Bytes;
}): Promise<Bytes> {
	const dek = randomBytes(32);
	try {
		const wrapped = await wrapDek(props.orgKey, props.binding, dek);
		const dataIv = randomBytes(12);
		const key = await crypto.subtle.importKey('raw', dek, 'AES-GCM', false, ['encrypt']);
		const ciphertext = new Uint8Array(
			await crypto.subtle.encrypt(
				{ name: 'AES-GCM', iv: dataIv, additionalData: encodeCredPayloadAad(props.binding) },
				key,
				props.plaintext,
			),
		);
		return packVaultEnvelopeV2({ version: 2, ...wrapped, dataIv, ciphertext });
	} finally {
		dek.fill(0);
	}
}
export async function openVaultEnvelopeV2(props: {
	readonly orgKey: ResolvedOrgKey;
	readonly binding: VaultEnvelopeBindingV2;
	readonly envelopeBytes: Uint8Array;
}): Promise<
	Refusal | { readonly ok: true; readonly plaintext: Bytes; readonly orgKeyGeneration: number }
> {
	const unwrapped = await unwrapDek(props.orgKey, props.binding, props.envelopeBytes);
	if (!unwrapped.ok) return unwrapped;
	const { fields, dek } = unwrapped;
	try {
		const key = await crypto.subtle.importKey('raw', dek, 'AES-GCM', false, ['decrypt']);
		const plaintext = new Uint8Array(
			await crypto.subtle.decrypt(
				{ name: 'AES-GCM', iv: fields.dataIv, additionalData: encodeCredPayloadAad(props.binding) },
				key,
				fields.ciphertext,
			),
		);
		return { ok: true, plaintext, orgKeyGeneration: fields.orgKeyGeneration };
	} catch {
		return authenticationFailed;
	} finally {
		dek.fill(0);
	}
}
/** Rotation only replaces the DEK wrap. The payload remains sealed under the original DEK. */
export async function rewrapVaultEnvelopeV2(props: {
	readonly sourceKey: ResolvedOrgKey;
	readonly targetKey: ResolvedOrgKey;
	readonly binding: WrapBinding;
	readonly envelopeBytes: Uint8Array;
}): Promise<Refusal | { readonly ok: true; readonly envelopeBytes: Bytes }> {
	const unwrapped = await unwrapDek(props.sourceKey, props.binding, props.envelopeBytes);
	if (!unwrapped.ok) return unwrapped;
	const { fields, dek } = unwrapped;
	try {
		const wrapped = await wrapDek(props.targetKey, props.binding, dek);
		return { ok: true, envelopeBytes: packVaultEnvelopeV2({ ...fields, ...wrapped }) };
	} finally {
		dek.fill(0);
	}
}
