import type {
	SignInPqCrypto,
	SigningBytes,
	WrapInput,
	Aes256GcmKekHandle,
	MlDsa65PrivateKeyHandle,
	MlDsa65PublicKeyHandle,
} from '#sign-in-core/signing-keys/pq-crypto-port';

export const mlDsa65Algorithm = 'ML-DSA-65';
type CipherParameters = {
	name: 'AES-GCM';
	iv: SigningBytes;
	additionalData: SigningBytes;
	tagLength: 128;
};
interface ModernSubtle {
	digest(algorithm: 'SHA-512', data: SigningBytes): Promise<ArrayBuffer>;
	importKey(
		format: 'raw' | 'raw-seed' | 'raw-public',
		bytes: SigningBytes,
		algorithm: { name: string },
		extractable: boolean,
		usages: string[],
	): Promise<CryptoKey>;
	getPublicKey(key: CryptoKey, usages: string[]): Promise<CryptoKey>;
	exportKey(format: 'raw-public', key: CryptoKey): Promise<ArrayBuffer>;
	sign(params: { name: string }, key: CryptoKey, data: SigningBytes): Promise<ArrayBuffer>;
	verify(
		params: { name: string },
		key: CryptoKey,
		signature: SigningBytes,
		data: SigningBytes,
	): Promise<boolean>;
	encrypt(params: CipherParameters, key: CryptoKey, data: SigningBytes): Promise<ArrayBuffer>;
	decrypt(params: CipherParameters, key: CryptoKey, data: SigningBytes): Promise<ArrayBuffer>;
}
function hasSigningMethods(value: object): value is ModernSubtle {
	return (
		'digest' in value &&
		typeof value.digest === 'function' &&
		'getPublicKey' in value &&
		typeof value.getPublicKey === 'function' &&
		'importKey' in value &&
		typeof value.importKey === 'function' &&
		'exportKey' in value &&
		typeof value.exportKey === 'function' &&
		'sign' in value &&
		typeof value.sign === 'function' &&
		'verify' in value &&
		typeof value.verify === 'function' &&
		'encrypt' in value &&
		typeof value.encrypt === 'function' &&
		'decrypt' in value &&
		typeof value.decrypt === 'function'
	);
}
function checkLength(bytes: SigningBytes, length: number): SigningBytes {
	if (bytes.length !== length) throw new Error('Unexpected signing material length');
	return bytes;
}
function privateKey(key: CryptoKey): key is MlDsa65PrivateKeyHandle {
	return (
		key.type === 'private' &&
		!key.extractable &&
		key.algorithm.name === mlDsa65Algorithm &&
		key.usages.includes('sign')
	);
}
function publicKey(key: CryptoKey): key is MlDsa65PublicKeyHandle {
	return (
		key.type === 'public' &&
		key.algorithm.name === mlDsa65Algorithm &&
		key.usages.includes('verify')
	);
}
function wrappingKey(key: CryptoKey): key is Aes256GcmKekHandle {
	return (
		key.type === 'secret' &&
		!key.extractable &&
		key.algorithm.name === 'AES-GCM' &&
		key.usages.includes('encrypt') &&
		key.usages.includes('decrypt')
	);
}
function parameters(input: WrapInput): CipherParameters {
	return {
		name: 'AES-GCM',
		iv: checkLength(input.nonce, 12),
		additionalData: input.aad,
		tagLength: 128,
	};
}
/** Both hosts inject their own runtime. Never probe a global while loading the portable package. */
export function bindSignInWebCrypto(host: {
	readonly subtle: object;
	readonly randomBytes: SignInPqCrypto['randomBytes'];
	readonly isBuffer: (value: unknown) => value is ArrayBuffer;
}): SignInPqCrypto {
	const { subtle } = host;
	if (!hasSigningMethods(subtle)) throw new Error('Modern signing algorithms unavailable');
	const algorithm = { name: mlDsa65Algorithm };
	function result(bytes: unknown, length: number): SigningBytes {
		if (!host.isBuffer(bytes)) throw new Error('Invalid WebCrypto result');
		const output = new Uint8Array(bytes);
		if (output.length !== length) {
			output.fill(0);
			throw new Error('Unexpected WebCrypto result length');
		}
		return output;
	}
	return {
		randomBytes: host.randomBytes,
		async sha512(data) {
			return result(await subtle.digest('SHA-512', data), 64);
		},
		async importAes256GcmKek(bytes) {
			const key = await subtle.importKey(
				'raw',
				checkLength(bytes, 32),
				{ name: 'AES-GCM' },
				false,
				['encrypt', 'decrypt'],
			);
			if (!wrappingKey(key)) throw new Error('Invalid wrapping key');
			return key;
		},
		async encryptAes256Gcm(input) {
			return result(
				await subtle.encrypt(parameters(input), input.key, checkLength(input.data, 32)),
				48,
			);
		},
		async decryptAes256Gcm(input) {
			return result(
				await subtle.decrypt(parameters(input), input.key, checkLength(input.data, 48)),
				32,
			);
		},
		async importMlDsa65Seed(bytes) {
			const key = await subtle.importKey('raw-seed', checkLength(bytes, 32), algorithm, false, [
				'sign',
			]);
			if (!privateKey(key)) throw new Error('Invalid signing key');
			return key;
		},
		async deriveMlDsa65PublicKey(key) {
			const derived = await subtle.getPublicKey(key, ['verify']);
			if (!publicKey(derived)) throw new Error('Invalid derived key');
			return result(await subtle.exportKey('raw-public', derived), 1952);
		},
		async importMlDsa65PublicKey(bytes) {
			const key = await subtle.importKey('raw-public', checkLength(bytes, 1952), algorithm, true, [
				'verify',
			]);
			if (!publicKey(key)) throw new Error('Invalid verification key');
			return key;
		},
		async signMlDsa65(key, data) {
			return result(await subtle.sign(algorithm, key, data), 3309);
		},
		async verifyMlDsa65(key, signature, data) {
			return signature.length === 3309 && (await subtle.verify(algorithm, key, signature, data));
		},
	};
}
