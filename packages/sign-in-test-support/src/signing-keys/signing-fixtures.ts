import {
	parseSignInDualSlotBindings,
	identifyKek,
	sealSignInSigningSeed,
	type SignInPqCrypto,
} from '@agent-collaboration/sign-in-core';
import { createNodeSignInPqCrypto } from '@agent-collaboration/sign-in-host-node';
export const fixtureId = (ordinal: number): string =>
	'019f0000-0000-7000-8000-' + ordinal.toString(16).padStart(12, '0');
export const entry = {
	kek_id: fixtureId(1),
	generation: 1,

	key_b64url: Buffer.alloc(32, 1).toString('base64url'),
};
export async function readingKeys(): Promise<{
	bindings: Awaited<ReturnType<typeof parseSignInDualSlotBindings>>;
	readableIdentities: Awaited<ReturnType<typeof identifyKek>>[];
}> {
	return {
		bindings: await parseSignInDualSlotBindings({ slotA: entry }, pqCrypto),
		readableIdentities: [await identifyKek('slotA', entry, pqCrypto)],
	};
}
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
		authorizedWriteSlot: entry,
		seed,
		pqCrypto: { ...port, randomBytes: (size) => new Uint8Array(size).fill(4) },
	});
