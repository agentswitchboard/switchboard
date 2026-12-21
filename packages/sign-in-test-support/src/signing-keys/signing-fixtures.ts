import {
	parseSignInKekDocument,
	sealSignInSigningSeed,
	type SignInPqCrypto,
} from '@agent-collaboration/sign-in-core';
import { createNodeSignInPqCrypto } from '@agent-collaboration/sign-in-host-node';
export const fixtureId = (ordinal: number): string =>
	'019f0000-0000-7000-8000-' + ordinal.toString(16).padStart(12, '0');
export const entry = {
	kek_id: fixtureId(1),
	generation: 1,
	role: 'write',
	key_b64url: Buffer.alloc(32, 1).toString('base64url'),
};
export const kekDocument = parseSignInKekDocument(JSON.stringify([entry]));
export const dbIdentity = fixtureId(2);
export const kid = fixtureId(3);
export const pqCrypto = createNodeSignInPqCrypto();
export const wrap = (
	seed: Uint8Array<ArrayBuffer>,
	port: SignInPqCrypto = pqCrypto,
): ReturnType<typeof sealSignInSigningSeed> =>
	sealSignInSigningSeed({
		kid,
		dbIdentity,
		kekDocument,
		seed,
		pqCrypto: { ...port, randomBytes: (size) => new Uint8Array(size).fill(4) },
	});
