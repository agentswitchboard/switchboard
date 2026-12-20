import { bindSignInWebCrypto } from '@agent-collaboration/sign-in-core';
import {
	createSignInSigningServices,
	createSignInSigningKeyAdmin,
	type SignInHttpConfiguration,
} from '@agent-collaboration/sign-in-core/better-auth';

import {
	signingSettings,
	genesisRequest,
} from '#sign-in-test-support/test-fixtures/signing-key-settings';

type Inputs = Parameters<typeof createSignInSigningServices>[0];
export function fixtureSigning(
	input: Pick<Inputs, 'platform' | 'openDatabase' | 'configuration' | 'store'>,
): ReturnType<typeof createSignInSigningServices> {
	const pqCrypto = bindSignInWebCrypto({
		subtle: crypto.subtle,
		randomBytes: (size) => crypto.getRandomValues(new Uint8Array(size)),
		isBuffer: (value): value is ArrayBuffer => value instanceof ArrayBuffer,
	});
	return createSignInSigningServices({
		...input,
		pqCrypto,
		expectedDbIdentity: signingSettings.dbIdentity,
		openFreshPrimaryDatabase: input.openDatabase,
		slots: { slotA: signingSettings.keyWrapKekSlotA },
	});
}
export async function initializeFixtureSigning(input: SignInHttpConfiguration): Promise<void> {
	const result = await createSignInSigningKeyAdmin(input).initializeEmptyStore(genesisRequest);
	if (result.kind !== 'committed' && result.kind !== 'acknowledged-prior')
		throw new Error('Fixture genesis failed');
}
