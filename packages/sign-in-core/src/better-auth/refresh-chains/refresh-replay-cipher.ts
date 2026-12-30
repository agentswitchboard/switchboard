import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';

import {
	serializeRefreshReplay,
	type RefreshReplayEnvelope,
} from '#sign-in-core/refresh-chains/refresh-chain-store';

/** Seals a replay record for storage: it holds a refresh token the client may still need. */
export async function encryptRefreshReplay(
	secret: string,
	envelope: RefreshReplayEnvelope,
): Promise<string> {
	return symmetricEncrypt({ key: secret, data: serializeRefreshReplay(envelope) });
}

/** Opens what `encryptRefreshReplay` stored, and throws when this secret did not seal it. */
export async function decryptRefreshReplay(secret: string, stored: string): Promise<string> {
	return symmetricDecrypt({ key: secret, data: stored });
}
