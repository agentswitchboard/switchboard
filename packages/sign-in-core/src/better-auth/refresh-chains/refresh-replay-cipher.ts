import { symmetricDecrypt } from 'better-auth/crypto';

import type { SignInCipherKeyUsage, SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import {
	serializeRefreshReplay,
	type RefreshReplayEnvelope,
} from '#sign-in-core/refresh-chains/refresh-chain-store';
import { decodeSigningBytes, encodeSigningBytes } from '#sign-in-core/signing-keys/pq-crypto-port';

type RefreshReplayHolder = RefreshReplayEnvelope['kind'];

const sealedPrefix = 'v1:';
const sealingContext = 'switchboard/sign-in/refresh-replay/v1';
const ivBytes = 12;
const tagBytes = 16;

/** Seals a replay record for storage: it holds a refresh token the client may still need. */
export async function encryptRefreshReplay(
	crypto: SignInCrypto,
	secret: string,
	envelope: RefreshReplayEnvelope,
): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(ivBytes));
	const sealed = await crypto.subtle.encrypt(
		replayCipher(iv, envelope.kind),
		await deriveReplayKey(crypto, secret, 'encrypt'),
		utf8(serializeRefreshReplay(envelope)),
	);
	const stored = new Uint8Array(ivBytes + sealed.byteLength);
	stored.set(iv);
	stored.set(new Uint8Array(sealed), ivBytes);
	return sealedPrefix + encodeSigningBytes(stored);
}

/**
 * Opens a stored replay record, and throws unless this secret sealed it for this kind of holder.
 * Only a machine can still hold a record the provider's own cipher sealed, from before 0009.
 */
export async function decryptRefreshReplay(
	crypto: SignInCrypto,
	secret: string,
	stored: string,
	holderKind: RefreshReplayHolder,
): Promise<string> {
	if (!stored.startsWith(sealedPrefix)) {
		if (holderKind === 'machine') return symmetricDecrypt({ key: secret, data: stored });
		throw new Error('Unsupported person CLI replay ciphertext format');
	}
	const bytes = decodeSigningBytes(stored.slice(sealedPrefix.length));
	if (bytes.length < ivBytes + tagBytes) throw new Error('Truncated replay ciphertext');
	const opened = await crypto.subtle.decrypt(
		replayCipher(bytes.slice(0, ivBytes), holderKind),
		await deriveReplayKey(crypto, secret, 'decrypt'),
		bytes.slice(ivBytes),
	);
	return new Response(opened).text();
}

function utf8(text: string): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(text);
}

/** The holder's kind is authenticated, so one kind's record never opens as the other's. */
function replayCipher(
	iv: Uint8Array<ArrayBuffer>,
	holderKind: RefreshReplayHolder,
): Parameters<SignInCrypto['subtle']['encrypt']>[0] {
	return {
		name: 'AES-GCM',
		iv,
		additionalData: utf8(`${sealingContext}:${holderKind}`),
		tagLength: 128,
	};
}

async function deriveReplayKey(
	{ subtle }: SignInCrypto,
	secret: string,
	usage: SignInCipherKeyUsage,
): Promise<CryptoKey> {
	return subtle.deriveKey(
		{ name: 'HKDF', hash: 'SHA-512', salt: utf8(sealingContext), info: utf8('aes-256-gcm') },
		await subtle.importKey('raw', utf8(secret), 'HKDF', false, ['deriveKey']),
		{ name: 'AES-GCM', length: 256 },
		false,
		[usage],
	);
}
