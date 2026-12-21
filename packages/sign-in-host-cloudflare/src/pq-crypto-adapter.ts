import { bindSignInWebCrypto, type SignInPqCrypto } from '@agent-collaboration/sign-in-core';

export function createCloudflareSignInPqCrypto(): SignInPqCrypto {
	const subtle = crypto.subtle;
	if (!('getPublicKey' in subtle) || typeof subtle.getPublicKey !== 'function')
		throw new Error('ML-DSA-65 unavailable');
	return bindSignInWebCrypto({
		subtle,
		randomBytes: (size) => crypto.getRandomValues(new Uint8Array(size)),
		isBuffer: (value): value is ArrayBuffer => value instanceof ArrayBuffer,
	});
}
