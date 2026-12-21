import { webcrypto } from 'node:crypto';

import { bindSignInWebCrypto, type SignInPqCrypto } from '@agent-collaboration/sign-in-core';
export function createNodeSignInPqCrypto(): SignInPqCrypto {
	const subtle = webcrypto.subtle;
	if (!('getPublicKey' in subtle) || typeof subtle.getPublicKey !== 'function')
		throw new Error('ML-DSA-65 unavailable');
	return bindSignInWebCrypto({
		subtle,
		randomBytes: (size) => webcrypto.getRandomValues(new Uint8Array(size)),
		isBuffer: (value): value is ArrayBuffer => value instanceof ArrayBuffer,
	});
}
