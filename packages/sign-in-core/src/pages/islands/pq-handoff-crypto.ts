import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

export const ONBOARDING_ENVELOPE_ALGORITHM_V2 = 'ML-KEM-768+ML-DSA-65+HKDF-SHA512+AES-256-GCM-v2';
export const TRANSCRIPT_VERSION_V2 = 2;
export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
export const ML_KEM_768_ENCAPSULATION_KEY_BYTES = 1184;
export const ML_KEM_768_CIPHERTEXT_BYTES = 1088;
export const ML_KEM_768_SHARED_SECRET_BYTES = 32;
export const AES_256_GCM_NONCE_BYTES = 12;
export const MAX_ONBOARDING_SECRET_BYTES = 64 * 1024;
export const MAX_SAFE_JS_INTEGER = Number.MAX_SAFE_INTEGER;

const harnessTags = ['codex', 'claude', 'antigravity', 'grok', 'cursor'] as const;
const methodTags = ['device_code', 'browser_code_paste', 'setup_token', 'native_api_key'] as const;
export type PqHandoffHarnessTag = (typeof harnessTags)[number];
export type PqOnboardingMethodTag = (typeof methodTags)[number];
export type PqHandoffFailureReason =
	| 'unsupported-algorithm'
	| 'invalid-key'
	| 'invalid-timestamp'
	| 'ceremony-expired'
	| 'machine-mismatch'
	| 'harness-mismatch'
	| 'ceremony-mismatch'
	| 'kid-mismatch'
	| 'invalid-signature'
	| 'invalid-secret'
	| 'invalid-challenge'
	| 'crypto-unavailable';

interface ChallengeIdentity {
	readonly ceremonyId: string;
	readonly machineId: string;
	readonly harness: PqHandoffHarnessTag;
	readonly kid: string;
	readonly expiresAtMs: number;
}
interface HandoffContext extends ChallengeIdentity {
	readonly method: PqOnboardingMethodTag;
	readonly authorizationUri: string | null;
	readonly algorithm: string;
}
export interface SealedMachineHandoffChallengeV2 extends HandoffContext {
	readonly ephemeralMlKem768EkB64: string;
	readonly mlDsa65SignatureB64: string;
}
interface DeviceCodeContext extends ChallengeIdentity {
	readonly verificationUri: string;
	readonly userCode: string;
}
export interface SignedDeviceCodeChallengeV2 extends DeviceCodeContext {
	readonly mlDsa65SignatureB64: string;
}
export interface SealedHandoffEnvelopeV2 {
	readonly ceremonyId: string;
	readonly algorithm: typeof ONBOARDING_ENVELOPE_ALGORITHM_V2;
	readonly kemCiphertextB64: string;
	readonly nonceB64: string;
	readonly aeadCiphertextB64: string;
}
export interface PqHandoffCryptoPorts {
	readonly subtle?: SubtleCrypto;
	readonly getRandomValues?: <T extends ArrayBufferView>(array: T) => T;
	readonly encapsulate?: (publicKey: Uint8Array) => {
		readonly cipherText: Uint8Array;
		readonly sharedSecret: Uint8Array;
	};
}

interface HandoffExpectations {
	readonly pinnedMachinePublicKeyB64: string;
	readonly expectedCeremonyId: string;
	readonly expectedMachineId: string;
	readonly expectedHarness: PqHandoffHarnessTag;
	readonly nowMs: number;
	readonly ports?: PqHandoffCryptoPorts;
}
interface VerifyDeviceInput extends HandoffExpectations {
	readonly challenge: SignedDeviceCodeChallengeV2;
}
interface SealSecretInput extends HandoffExpectations {
	readonly challenge: SealedMachineHandoffChallengeV2;
	readonly secret: string;
}
type Refusal = { readonly ok: false; readonly reason: PqHandoffFailureReason };
type VerificationResult = { readonly ok: true; readonly kid: string } | Refusal;
type SealingResult = { readonly ok: true; readonly envelope: SealedHandoffEnvelopeV2 } | Refusal;

type Bytes = Uint8Array<ArrayBuffer>;
const utf8 = new TextEncoder();

export function encodeLpFields(
	domainAsciiWithNul: string,
	version: number,
	fields: readonly Uint8Array[],
): Bytes {
	const domain = utf8.encode(domainAsciiWithNul);
	let size = domain.length + 1;
	for (const field of fields) {
		if (field.length > 0xffff_ffff) throw new RangeError('Oversized transcript field');
		size += 4 + field.length;
	}
	const encoded = new Uint8Array(size);
	const view = new DataView(encoded.buffer);
	encoded.set(domain);
	encoded[domain.length] = version;
	let offset = domain.length + 1;
	for (const field of fields) {
		view.setUint32(offset, field.length, false);
		encoded.set(field, offset + 4);
		offset += 4 + field.length;
	}
	return encoded;
}

function validExpiry(value: number): boolean {
	return Number.isSafeInteger(value) && value >= 1 && value <= MAX_SAFE_JS_INTEGER;
}

export function encodeInt64Be(value: number): Bytes {
	if (!validExpiry(value)) throw new RangeError('Invalid timestamp');
	const encoded = new Uint8Array(8);
	new DataView(encoded.buffer).setBigInt64(0, BigInt(value), false);
	return encoded;
}

function encodeBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let start = 0; start < bytes.length; start += 8192)
		binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
	return btoa(binary);
}

export function decodeStrictBase64(value: string, maxBytes: number): Bytes {
	if (
		typeof value !== 'string' ||
		!Number.isSafeInteger(maxBytes) ||
		maxBytes < 0 ||
		value.length > 4 * Math.ceil(maxBytes / 3) ||
		value.length % 4 !== 0 ||
		!/^[a-zA-Z0-9+/]*={0,2}$/u.test(value)
	)
		throw new RangeError('Invalid base64');
	const binary = atob(value);
	if (binary.length > maxBytes || btoa(binary) !== value)
		throw new RangeError('Noncanonical or oversized base64');
	return Uint8Array.from(binary, (char: string): number => char.charCodeAt(0));
}

function decodeFixed(value: string, size: number): Bytes | null {
	try {
		const bytes = decodeStrictBase64(value, size);
		return bytes.length === size ? bytes : null;
	} catch {
		return null;
	}
}

export async function deriveMachineSigningKid(
	publicKeyBytes: Uint8Array,
	subtle: SubtleCrypto,
): Promise<string> {
	if (publicKeyBytes.length !== ML_DSA_65_PUBLIC_KEY_BYTES)
		throw new RangeError('Invalid signing key length');
	const digest = await subtle.digest('SHA-512', new Uint8Array(publicKeyBytes));
	const prefix = Array.from(new Uint8Array(digest, 0, 16), (byte: number): string =>
		byte.toString(16).padStart(2, '0'),
	).join('');
	return `mldsa65-sha512-${prefix}`;
}

function bindingFields(context: ChallengeIdentity): readonly Bytes[] {
	return [
		utf8.encode(context.ceremonyId),
		utf8.encode(context.machineId),
		utf8.encode(context.harness),
	];
}

function handoffFields(context: HandoffContext, ek: Uint8Array): readonly Uint8Array[] {
	if (
		context.algorithm !== ONBOARDING_ENVELOPE_ALGORITHM_V2 ||
		ek.length !== ML_KEM_768_ENCAPSULATION_KEY_BYTES
	)
		throw new RangeError('Invalid handoff parameters');
	return [
		utf8.encode(context.algorithm),
		...bindingFields(context),
		utf8.encode(context.kid),
		utf8.encode(context.method),
		utf8.encode(context.authorizationUri ?? ''),
		encodeInt64Be(context.expiresAtMs),
		ek,
	];
}

export function buildChallengeTranscriptV2(context: HandoffContext, ek: Uint8Array): Bytes {
	return encodeLpFields(
		'switchboard.onboarding.challenge.v2\0',
		TRANSCRIPT_VERSION_V2,
		handoffFields(context, ek),
	);
}

export function buildDeviceCodeTranscriptV2(context: DeviceCodeContext): Bytes {
	return encodeLpFields('switchboard.onboarding.device-code.v2\0', TRANSCRIPT_VERSION_V2, [
		...bindingFields(context),
		utf8.encode(context.kid),
		utf8.encode(context.verificationUri),
		utf8.encode(context.userCode),
		encodeInt64Be(context.expiresAtMs),
	]);
}

export function buildAeadKeyInfoV2(context: HandoffContext, kemCiphertext: Uint8Array): Bytes {
	if (
		context.algorithm !== ONBOARDING_ENVELOPE_ALGORITHM_V2 ||
		kemCiphertext.length !== ML_KEM_768_CIPHERTEXT_BYTES
	)
		throw new RangeError('Invalid key derivation parameters');
	return encodeLpFields('switchboard.onboarding.aead-key.v2\0', TRANSCRIPT_VERSION_V2, [
		utf8.encode(context.algorithm),
		...bindingFields(context),
		kemCiphertext,
	]);
}

export function buildEnvelopeAadV2(
	context: HandoffContext,
	ek: Uint8Array,
	kemCiphertext: Uint8Array,
): Bytes {
	if (kemCiphertext.length !== ML_KEM_768_CIPHERTEXT_BYTES)
		throw new RangeError('Invalid ciphertext length');
	return encodeLpFields('switchboard.onboarding.envelope-aad.v2\0', TRANSCRIPT_VERSION_V2, [
		...handoffFields(context, ek),
		kemCiphertext,
	]);
}

async function hmacSha512(subtle: SubtleCrypto, key: Bytes, data: Bytes): Promise<Bytes> {
	const handle = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-512' }, false, [
		'sign',
	]);
	return new Uint8Array(await subtle.sign('HMAC', handle, data));
}

export async function deriveAeadKeyBytesV2(input: {
	readonly subtle: SubtleCrypto;
	readonly sharedSecret: Uint8Array;
	readonly challengeTranscript: Bytes;
	readonly keyInfo: Bytes;
}): Promise<Bytes> {
	const { subtle, sharedSecret, challengeTranscript, keyInfo } = input;
	if (sharedSecret.length !== ML_KEM_768_SHARED_SECRET_BYTES)
		throw new RangeError('Invalid shared secret length');
	// Node 24 limits native HKDF info to 1,024 bytes. Keep the full v2 info
	// and use RFC 5869 extract and one expand block for the 32-byte AES key.
	const salt = new Uint8Array(await subtle.digest('SHA-512', challengeTranscript));
	const material = new Uint8Array(sharedSecret);
	let prk: Bytes | undefined;
	let firstBlock: Bytes | undefined;
	try {
		prk = await hmacSha512(subtle, salt, material);
		const expansion = new Uint8Array(keyInfo.length + 1);
		expansion.set(keyInfo);
		expansion[keyInfo.length] = 1;
		firstBlock = await hmacSha512(subtle, prk, expansion);
		return firstBlock.slice(0, 32);
	} finally {
		material.fill(0);
		prk?.fill(0);
		firstBlock?.fill(0);
	}
}

export async function encryptAeadV2(input: {
	readonly subtle: SubtleCrypto;
	readonly keyBytes: Bytes;
	readonly nonce: Bytes;
	readonly aad: Bytes;
	readonly plaintext: Bytes;
}): Promise<Bytes> {
	const { subtle, keyBytes, nonce, aad, plaintext } = input;
	if (keyBytes.length !== 32 || nonce.length !== AES_256_GCM_NONCE_BYTES)
		throw new RangeError('Invalid AES-GCM parameters');
	const key = await subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
	return new Uint8Array(
		await subtle.encrypt(
			{ name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
			key,
			plaintext,
		),
	);
}

function refuse(reason: PqHandoffFailureReason): Refusal {
	return { ok: false, reason };
}

function validText(value: string): boolean {
	return typeof value === 'string' && value.length > 0 && value.isWellFormed();
}

function validateBinding(input: HandoffExpectations, challenge: ChallengeIdentity): Refusal | null {
	if (
		!validText(challenge.ceremonyId) ||
		!validText(challenge.machineId) ||
		!harnessTags.includes(challenge.harness)
	)
		return refuse('invalid-challenge');
	if (challenge.ceremonyId !== input.expectedCeremonyId) return refuse('ceremony-mismatch');
	if (challenge.machineId !== input.expectedMachineId) return refuse('machine-mismatch');
	if (challenge.harness !== input.expectedHarness) return refuse('harness-mismatch');
	if (!validExpiry(challenge.expiresAtMs) || !Number.isSafeInteger(input.nowMs) || input.nowMs < 0)
		return refuse('invalid-timestamp');
	if (input.nowMs >= challenge.expiresAtMs) return refuse('ceremony-expired');
	return null;
}

async function verifyMachineSignature(input: {
	readonly pinnedMachinePublicKeyB64: string;
	readonly challenge: SignedDeviceCodeChallengeV2 | SealedMachineHandoffChallengeV2;
	readonly transcript: Bytes;
	readonly subtle: SubtleCrypto;
}): Promise<VerificationResult> {
	const { subtle, challenge, transcript } = input;
	const publicKey = decodeFixed(input.pinnedMachinePublicKeyB64, ML_DSA_65_PUBLIC_KEY_BYTES);
	if (!publicKey) return refuse('invalid-key');
	const kid = await deriveMachineSigningKid(publicKey, subtle);
	if (challenge.kid !== kid) return refuse('kid-mismatch');
	const signature = decodeFixed(challenge.mlDsa65SignatureB64, ML_DSA_65_SIGNATURE_BYTES);
	if (!signature) return refuse('invalid-signature');
	try {
		return ml_dsa65.verify(signature, transcript, publicKey)
			? { ok: true, kid }
			: refuse('invalid-signature');
	} catch {
		return refuse('invalid-signature');
	}
}

export async function verifySignedDeviceCodeChallengeV2(
	input: VerifyDeviceInput,
): Promise<VerificationResult> {
	try {
		const challenge = { ...input.challenge };
		const invalid = validateBinding(input, challenge);
		if (invalid) return invalid;
		if (!validText(challenge.verificationUri) || !validText(challenge.userCode))
			return refuse('invalid-challenge');
		const transcript = buildDeviceCodeTranscriptV2(challenge);
		try {
			return await verifyMachineSignature({
				challenge,
				transcript,
				pinnedMachinePublicKeyB64: input.pinnedMachinePublicKeyB64,
				subtle: input.ports?.subtle ?? globalThis.crypto.subtle,
			});
		} finally {
			transcript.fill(0);
		}
	} catch {
		return refuse('crypto-unavailable');
	}
}

async function sealVerifiedChallenge(input: {
	readonly challenge: SealedMachineHandoffChallengeV2;
	readonly ek: Bytes;
	readonly challengeTranscript: Bytes;
	readonly plaintext: Bytes;
	readonly subtle: SubtleCrypto;
	readonly ports: PqHandoffCryptoPorts;
}): Promise<SealingResult> {
	const { challenge, ek, challengeTranscript, plaintext, subtle, ports } = input;
	let sharedSecret: Uint8Array | undefined;
	let keyBytes: Bytes | undefined;
	try {
		const encapsulated = ports.encapsulate ? ports.encapsulate(ek) : ml_kem768.encapsulate(ek);
		sharedSecret = encapsulated.sharedSecret;
		const kemCiphertext = encapsulated.cipherText;
		const keyInfo = buildAeadKeyInfoV2(challenge, kemCiphertext);
		const aad = buildEnvelopeAadV2(challenge, ek, kemCiphertext);
		keyBytes = await deriveAeadKeyBytesV2({ subtle, sharedSecret, challengeTranscript, keyInfo });
		const nonceBytes = new Uint8Array(AES_256_GCM_NONCE_BYTES);
		const nonce = ports.getRandomValues
			? ports.getRandomValues(nonceBytes)
			: globalThis.crypto.getRandomValues(nonceBytes);
		const encrypted = await encryptAeadV2({ subtle, keyBytes, nonce, aad, plaintext });
		return {
			ok: true,
			envelope: {
				ceremonyId: challenge.ceremonyId,
				algorithm: ONBOARDING_ENVELOPE_ALGORITHM_V2,
				kemCiphertextB64: encodeBase64(kemCiphertext),
				nonceB64: encodeBase64(nonce),
				aeadCiphertextB64: encodeBase64(encrypted),
			},
		};
	} finally {
		sharedSecret?.fill(0);
		keyBytes?.fill(0);
	}
}

async function authenticateHandoff(input: Omit<SealSecretInput, 'secret'>): Promise<
	| Refusal
	| {
			ok: true;
			challenge: SealedMachineHandoffChallengeV2;
			ek: Bytes;
			challengeTranscript: Bytes;
			subtle: SubtleCrypto;
	  }
> {
	const challenge = { ...input.challenge };
	if (challenge.algorithm !== ONBOARDING_ENVELOPE_ALGORITHM_V2)
		return refuse('unsupported-algorithm');
	const invalid = validateBinding(input, challenge);
	if (invalid) return invalid;
	if (!methodTags.includes(challenge.method) || challenge.method === 'device_code')
		return refuse('invalid-challenge');
	if (challenge.method === 'browser_code_paste') {
		if (challenge.authorizationUri === null || !validText(challenge.authorizationUri))
			return refuse('invalid-challenge');
	} else if (challenge.authorizationUri !== null) return refuse('invalid-challenge');
	const ek = decodeFixed(challenge.ephemeralMlKem768EkB64, ML_KEM_768_ENCAPSULATION_KEY_BYTES);
	if (!ek) return refuse('invalid-key');
	const challengeTranscript = buildChallengeTranscriptV2(challenge, ek);
	const subtle = input.ports?.subtle ?? globalThis.crypto.subtle;
	const verification = await verifyMachineSignature({
		pinnedMachinePublicKeyB64: input.pinnedMachinePublicKeyB64,
		challenge,
		transcript: challengeTranscript,
		subtle,
	});
	return verification.ok ? { ok: true, challenge, ek, challengeTranscript, subtle } : verification;
}

export async function verifySealedHandoffChallenge(
	input: Omit<SealSecretInput, 'secret'>,
): Promise<VerificationResult> {
	try {
		const result = await authenticateHandoff(input);
		return result.ok ? { ok: true, kid: result.challenge.kid } : result;
	} catch {
		return refuse('crypto-unavailable');
	}
}

export async function sealOnboardingSecretForChallengeV2(
	input: SealSecretInput,
): Promise<SealingResult> {
	let secretBytes: Bytes | undefined;
	try {
		const { secret, ports = {} } = input;
		if (!validText(secret) || secret.length > MAX_ONBOARDING_SECRET_BYTES)
			return refuse('invalid-secret');
		secretBytes = utf8.encode(secret);
		if (secretBytes.length > MAX_ONBOARDING_SECRET_BYTES) return refuse('invalid-secret');
		const result = await authenticateHandoff(input);
		if (!result.ok) return result;
		return await sealVerifiedChallenge({ ...result, plaintext: secretBytes, ports });
	} catch {
		return refuse('crypto-unavailable');
	} finally {
		secretBytes?.fill(0);
	}
}
