export type SigningBytes = Uint8Array<ArrayBuffer>;
declare const keyBrand: unique symbol;
type KeyHandle<Kind extends string> = CryptoKey & { readonly [keyBrand]: Kind };
export type MlDsa65PrivateKeyHandle = KeyHandle<'private'>;
export type MlDsa65PublicKeyHandle = KeyHandle<'public'>;
export type Aes256GcmKekHandle = KeyHandle<'secret'>;
export interface WrapInput {
	readonly key: Aes256GcmKekHandle;
	readonly nonce: SigningBytes;
	readonly aad: SigningBytes;
	readonly data: SigningBytes;
}
export interface SignInPqCrypto {
	randomBytes(size: number): SigningBytes;
	sha512(data: SigningBytes): Promise<SigningBytes>;
	importAes256GcmKek(bytes: SigningBytes): Promise<Aes256GcmKekHandle>;
	encryptAes256Gcm(input: WrapInput): Promise<SigningBytes>;
	decryptAes256Gcm(input: WrapInput): Promise<SigningBytes>;
	importMlDsa65Seed(seed: SigningBytes): Promise<MlDsa65PrivateKeyHandle>;
	deriveMlDsa65PublicKey(key: MlDsa65PrivateKeyHandle): Promise<SigningBytes>;
	importMlDsa65PublicKey(bytes: SigningBytes): Promise<MlDsa65PublicKeyHandle>;
	signMlDsa65(key: MlDsa65PrivateKeyHandle, data: SigningBytes): Promise<SigningBytes>;
	verifyMlDsa65(
		key: MlDsa65PublicKeyHandle,
		signature: SigningBytes,
		data: SigningBytes,
	): Promise<boolean>;
}
export function encodeSigningBytes(bytes: Uint8Array): string {
	let binary = '';
	for (let start = 0; start < bytes.length; start += 8192)
		binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}
export function decodeSigningBytes(value: string): SigningBytes {
	if (!/^[a-zA-Z0-9_-]+$/u.test(value)) throw new Error('Invalid base64url');
	const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
	const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
	if (encodeSigningBytes(bytes) !== value) {
		bytes.fill(0);
		throw new Error('Noncanonical base64url');
	}
	return bytes;
}
export function u32be(value: number): SigningBytes {
	return new Uint8Array([value >>> 24, value >>> 16, value >>> 8, value]);
}
export function equalSigningBytes(left: Uint8Array, right: Uint8Array): boolean {
	if (left.length !== right.length) return false;
	let diff = 0;
	for (const [index, byte] of left.entries()) diff |= byte ^ (right[index] ?? 0);
	return diff === 0;
}
export function signingAscii(bytes: Uint8Array): string {
	if (bytes.some((byte) => byte < 32 || byte > 126)) throw new Error('Invalid ASCII');
	return String.fromCharCode(...bytes);
}
