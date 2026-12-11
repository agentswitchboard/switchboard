import {
	concatenateBytes,
	copyBytes,
	decodeBase64Url,
	decodeUtf8,
	encodeBase64Url,
	encodeUtf8,
	randomBytes,
} from '#tool-vault-core/vault-byte-encoding';
import {
	deriveKekVerifierKey,
	deriveOrganizationWrappingKey,
	findVaultKek,
	type VaultKek,
	type VaultKekRing,
} from '#tool-vault-core/vault-kek-ring';

/**
 * Two-layer envelope encryption for every secret-bearing Vault row (program design §5, D4):
 * a fresh 256-bit DEK per seal encrypts the payload (AES-256-GCM, 96-bit `data_iv`,
 * AAD `cred/v1|<org_id>|<row_id>|<account_gen>|<ver>`), and the DEK is wrapped under
 * HKDF-SHA256(KEK, org_id) (AES-256-GCM, 96-bit `wrap_iv`,
 * AAD `dek/v1|<org_id>|<row_id>|<kek_id>|<kek_gen>`). Moving ciphertext to another org, row,
 * generation, version or key fails authentication.
 *
 * Packed v1 layout (big-endian):
 * `0x01 | kek_gen u32 | kek_id_len u8 | kek_id | wrap_iv[12] | wrapped_dek[48] | data_iv[12] | ciphertext`
 */
export interface PackedVaultEnvelopeV1 {
	readonly version: 1;
	readonly kekGen: number;
	readonly kekId: string;
	readonly wrapIv: Uint8Array<ArrayBuffer>;
	readonly wrappedDek: Uint8Array<ArrayBuffer>;
	readonly dataIv: Uint8Array<ArrayBuffer>;
	readonly ciphertext: Uint8Array<ArrayBuffer>;
}

/** What one envelope is bound to; every field enters the payload AAD. */
export interface VaultEnvelopeBinding {
	readonly orgId: string;
	readonly rowId: string;
	readonly rowGeneration: number;
	readonly rowVersion: number;
}

export type VaultEnvelopeOpenResult =
	| { readonly ok: true; readonly plaintext: Uint8Array<ArrayBuffer>; readonly kekGen: number }
	| {
			readonly ok: false;
			readonly reason: 'malformed' | 'unknown_key_generation' | 'authentication_failed';
	  };

const envelopeVersion = 1;
const ivByteLength = 12;
const dekByteLength = 32;
const gcmTagByteLength = 16;
const wrappedDekByteLength = dekByteLength + gcmTagByteLength;
const maxKekIdByteLength = 64;

function dekAdditionalData(
	orgId: string,
	rowId: string,
	kek: { kekId: string; kekGen: number },
): Uint8Array<ArrayBuffer> {
	return encodeUtf8(`dek/v1|${orgId}|${rowId}|${kek.kekId}|${kek.kekGen}`);
}

function payloadAdditionalData(binding: VaultEnvelopeBinding): Uint8Array<ArrayBuffer> {
	return encodeUtf8(
		`cred/v1|${binding.orgId}|${binding.rowId}|${binding.rowGeneration}|${binding.rowVersion}`,
	);
}

export function packVaultEnvelopeV1(envelope: PackedVaultEnvelopeV1): Uint8Array<ArrayBuffer> {
	const kekIdBytes = encodeUtf8(envelope.kekId);
	const header = new Uint8Array(6);
	const headerView = new DataView(header.buffer);
	headerView.setUint8(0, envelope.version);
	headerView.setUint32(1, envelope.kekGen);
	headerView.setUint8(5, kekIdBytes.byteLength);
	return concatenateBytes([
		header,
		kekIdBytes,
		envelope.wrapIv,
		envelope.wrappedDek,
		envelope.dataIv,
		envelope.ciphertext,
	]);
}

/** Strictly parses a packed v1 envelope; any other version or truncated layout is `null`. */
export function unpackVaultEnvelopeV1(packed: Uint8Array): PackedVaultEnvelopeV1 | null {
	if (packed.byteLength < 6) {
		return null;
	}
	const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
	if (view.getUint8(0) !== envelopeVersion) {
		return null;
	}
	const kekGen = view.getUint32(1);
	const kekIdLength = view.getUint8(5);
	const fixedLength = 6 + kekIdLength + ivByteLength + wrappedDekByteLength + ivByteLength;
	if (
		kekIdLength === 0 ||
		kekIdLength > maxKekIdByteLength ||
		packed.byteLength < fixedLength + gcmTagByteLength
	) {
		return null;
	}
	const kekId = decodeUtf8(packed.subarray(6, 6 + kekIdLength));
	if (kekId === null) {
		return null;
	}
	let offset = 6 + kekIdLength;
	const take = (length: number): Uint8Array<ArrayBuffer> => {
		const slice = copyBytes(packed.subarray(offset, offset + length));
		offset += length;
		return slice;
	};
	const wrapIv = take(ivByteLength);
	const wrappedDek = take(wrappedDekByteLength);
	const dataIv = take(ivByteLength);
	const ciphertext = take(packed.byteLength - offset);
	return { version: envelopeVersion, kekGen, kekId, wrapIv, wrappedDek, dataIv, ciphertext };
}

async function wrapDek(
	kek: VaultKek,
	orgId: string,
	rowId: string,
	dek: Uint8Array<ArrayBuffer>,
): Promise<{ wrapIv: Uint8Array<ArrayBuffer>; wrappedDek: Uint8Array<ArrayBuffer> }> {
	const wrapIv = randomBytes(ivByteLength);
	const wrappedDek = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv: wrapIv, additionalData: dekAdditionalData(orgId, rowId, kek) },
			await deriveOrganizationWrappingKey(kek, orgId),
			dek,
		),
	);
	return { wrapIv, wrappedDek };
}

async function unwrapDek(
	kek: VaultKek,
	orgId: string,
	rowId: string,
	envelope: PackedVaultEnvelopeV1,
): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(
		await crypto.subtle.decrypt(
			{
				name: 'AES-GCM',
				iv: envelope.wrapIv,
				additionalData: dekAdditionalData(orgId, rowId, envelope),
			},
			await deriveOrganizationWrappingKey(kek, orgId),
			envelope.wrappedDek,
		),
	);
}

async function importDek(dek: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
	return await crypto.subtle.importKey('raw', dek, { name: 'AES-GCM' }, false, [
		'encrypt',
		'decrypt',
	]);
}

export interface SealVaultEnvelopeProps {
	readonly keyRing: VaultKekRing;
	readonly binding: VaultEnvelopeBinding;
	readonly plaintext: Uint8Array<ArrayBuffer>;
}

/** Seals under the ring's write key with a fresh DEK and fresh IVs. */
export async function sealVaultEnvelopeV1(
	props: SealVaultEnvelopeProps,
): Promise<Uint8Array<ArrayBuffer>> {
	const kek = props.keyRing.writeKey;
	const dek = randomBytes(dekByteLength);
	const dataIv = randomBytes(ivByteLength);
	const ciphertext = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv: dataIv, additionalData: payloadAdditionalData(props.binding) },
			await importDek(dek),
			props.plaintext,
		),
	);
	const { wrapIv, wrappedDek } = await wrapDek(kek, props.binding.orgId, props.binding.rowId, dek);
	dek.fill(0);
	return packVaultEnvelopeV1({
		version: envelopeVersion,
		kekGen: kek.kekGen,
		kekId: kek.kekId,
		wrapIv,
		wrappedDek,
		dataIv,
		ciphertext,
	});
}

export interface OpenVaultEnvelopeProps {
	readonly keyRing: VaultKekRing;
	readonly binding: VaultEnvelopeBinding;
	readonly envelopeBytes: Uint8Array;
}

/** Opens with whichever ring key matches the envelope's generation and id. */
export async function openVaultEnvelopeV1(
	props: OpenVaultEnvelopeProps,
): Promise<VaultEnvelopeOpenResult> {
	const envelope = unpackVaultEnvelopeV1(props.envelopeBytes);
	if (envelope === null) {
		return { ok: false, reason: 'malformed' };
	}
	const kek = findVaultKek(props.keyRing, envelope.kekGen);
	if (kek?.kekId !== envelope.kekId) {
		return { ok: false, reason: 'unknown_key_generation' };
	}
	try {
		const dek = await unwrapDek(kek, props.binding.orgId, props.binding.rowId, envelope);
		const plaintext = new Uint8Array(
			await crypto.subtle.decrypt(
				{
					name: 'AES-GCM',
					iv: envelope.dataIv,
					additionalData: payloadAdditionalData(props.binding),
				},
				await importDek(dek),
				envelope.ciphertext,
			),
		);
		dek.fill(0);
		return { ok: true, plaintext, kekGen: envelope.kekGen };
	} catch {
		return { ok: false, reason: 'authentication_failed' };
	}
}

export interface RewrapVaultEnvelopeProps {
	readonly keyRing: VaultKekRing;
	readonly orgId: string;
	readonly rowId: string;
	readonly envelopeBytes: Uint8Array;
}

/**
 * KEK rotation step: unwraps the row DEK under its old KEK and wraps it under the write key.
 * The payload ciphertext, `data_iv` and payload AAD are unchanged.
 */
export async function rewrapVaultEnvelopeV1(props: RewrapVaultEnvelopeProps): Promise<
	| { readonly ok: true; readonly envelopeBytes: Uint8Array<ArrayBuffer> }
	| {
			readonly ok: false;
			readonly reason: 'malformed' | 'unknown_key_generation' | 'authentication_failed';
	  }
> {
	const envelope = unpackVaultEnvelopeV1(props.envelopeBytes);
	if (envelope === null) {
		return { ok: false, reason: 'malformed' };
	}
	const oldKek = findVaultKek(props.keyRing, envelope.kekGen);
	if (oldKek?.kekId !== envelope.kekId) {
		return { ok: false, reason: 'unknown_key_generation' };
	}
	let dek: Uint8Array<ArrayBuffer>;
	try {
		dek = await unwrapDek(oldKek, props.orgId, props.rowId, envelope);
	} catch {
		return { ok: false, reason: 'authentication_failed' };
	}
	const writeKey = props.keyRing.writeKey;
	const { wrapIv, wrappedDek } = await wrapDek(writeKey, props.orgId, props.rowId, dek);
	dek.fill(0);
	return {
		ok: true,
		envelopeBytes: packVaultEnvelopeV1({
			...envelope,
			kekGen: writeKey.kekGen,
			kekId: writeKey.kekId,
			wrapIv,
			wrappedDek,
		}),
	};
}

/** The envelope's KEK generation without opening it; `null` when it is not a v1 envelope. */
export function readVaultEnvelopeKekGeneration(envelopeBytes: Uint8Array): number | null {
	return unpackVaultEnvelopeV1(envelopeBytes)?.kekGen ?? null;
}

function kekVerifierMessage(orgId: string, kek: VaultKek): Uint8Array<ArrayBuffer> {
	return encodeUtf8(`kek-verifier/v1|${orgId}|${kek.kekId}|${kek.kekGen}`);
}

/**
 * `kek_verifier_v1`:
 * `v1.<kek_gen>.<base64url(utf8 kek_id)>.<HMAC-SHA256(HKDF(KEK, "kek-verifier/v1"), message)>`.
 * Stored beside the commit floor so a boot with the wrong `MCP_VAULT_KEKS` is refused before
 * any row is read or written. The KEK id is base64url-encoded because accepted ids may contain
 * `.`, the field separator; base64url never does, so every accepted id round-trips.
 */
export async function computeKekVerifierV1(kek: VaultKek, orgId: string): Promise<string> {
	const mac = new Uint8Array(
		await crypto.subtle.sign(
			'HMAC',
			await deriveKekVerifierKey(kek),
			kekVerifierMessage(orgId, kek),
		),
	);
	return `v1.${kek.kekGen}.${encodeBase64Url(encodeUtf8(kek.kekId))}.${encodeBase64Url(mac)}`;
}

/** Constant-time check (WebCrypto HMAC verify) that `verifier` was made by exactly this KEK. */
export async function verifyKekVerifierV1(
	kek: VaultKek,
	orgId: string,
	verifier: string,
): Promise<boolean> {
	const parts = verifier.split('.');
	const encodedKekId = decodeBase64Url(parts[2] ?? '');
	if (
		parts.length !== 4 ||
		parts[0] !== 'v1' ||
		parts[1] !== String(kek.kekGen) ||
		encodedKekId === null ||
		decodeUtf8(encodedKekId) !== kek.kekId
	) {
		return false;
	}
	const mac = decodeBase64Url(parts[3] ?? '');
	if (mac === null) {
		return false;
	}
	return await crypto.subtle.verify(
		'HMAC',
		await deriveKekVerifierKey(kek),
		mac,
		kekVerifierMessage(orgId, kek),
	);
}
