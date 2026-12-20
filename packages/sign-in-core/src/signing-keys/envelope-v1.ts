import { z } from 'zod';

import {
	decodeSigningBytes,
	encodeSigningBytes,
	equalSigningBytes,
	signingAscii,
	u32be,
	type SigningBytes,
	type SignInPqCrypto,
	type MlDsa65PrivateKeyHandle,
	type Aes256GcmKekHandle,
} from '#sign-in-core/signing-keys/pq-crypto-port';
import { mlDsa65Algorithm } from '#sign-in-core/signing-keys/webcrypto-signing';

const keyId = z.uuidv7().lowercase();
const entrySchema = z.strictObject({
	kek_id: keyId,
	generation: z.int().positive(),
	role: z.enum(['write', 'read']),
	key_b64url: z.string().length(43),
});
type Entry = z.infer<typeof entrySchema>;
export type SignInKekDocument = readonly Readonly<Entry>[];
export function parseSignInKekDocument(rawJson: string): SignInKekDocument {
	try {
		return parseSignInKekEntries(JSON.parse(rawJson));
	} catch {
		throw new Error('Invalid signing KEK document');
	}
}
export function parseSignInKekEntries(raw: unknown): SignInKekDocument {
	try {
		const entries = z.array(entrySchema).nonempty().parse(raw);
		let generation = 0;
		const ids = new Set<string>();
		for (const item of entries) {
			if (ids.has(item.kek_id) || item.generation <= generation) throw new Error();
			ids.add(item.kek_id);
			generation = item.generation;
			const bytes = decodeSigningBytes(item.key_b64url);
			bytes.fill(0);
			if (bytes.length !== 32) throw new Error();
			Object.freeze(item);
		}
		if (entries.filter((item) => item.role === 'write').length !== 1) throw new Error();
		return Object.freeze(entries);
	} catch {
		throw new Error('Invalid signing KEK document');
	}
}
async function importKek(port: SignInPqCrypto, item: Entry): Promise<Aes256GcmKekHandle> {
	const bytes = decodeSigningBytes(item.key_b64url);
	try {
		return await port.importAes256GcmKek(bytes);
	} finally {
		bytes.fill(0);
	}
}
const encoder = new TextEncoder();
const purpose = 'sign_in_token_signing';
interface Scope {
	readonly kid: string;
	readonly dbIdentity: string;
}
export function buildSignInEnvelopeV1Aad(scope: Scope & { readonly kekId: string }): SigningBytes {
	const fields = [
		'aes-256-gcm',
		keyId.parse(scope.kekId),
		keyId.parse(scope.dbIdentity),
		keyId.parse(scope.kid),
		mlDsa65Algorithm,
		purpose,
	];
	return new Uint8Array([
		...encoder.encode('switchboard/sign-in/signing-key-wrap'),
		1,
		...fields.flatMap((field) => {
			const bytes = encoder.encode(field);
			return Array.from(u32be(bytes.length)).concat(Array.from(bytes));
		}),
	]);
}
interface KeyEnvironment {
	readonly pqCrypto: SignInPqCrypto;
	readonly kekDocument: SignInKekDocument;
}
interface SealInput extends Scope, KeyEnvironment {
	readonly seed?: SigningBytes;
}
interface SealedRow extends Scope {
	readonly algorithm: string;
	readonly keyPurpose: string;
	readonly kekId: string;
	readonly publicKeyB64url: string;
	readonly wrappedSeedB64url: string;
}
const sealAuthority = Object.freeze({});
export class SealedSignInSeed {
	readonly #sealedEnvelope: SealedRow;
	private constructor(authority: object, row: SealedRow) {
		if (authority !== sealAuthority) throw new TypeError('Invalid seed origin');
		this.#sealedEnvelope = Object.freeze(row);
		Object.freeze(this);
	}
	get row(): SealedRow {
		return this.#sealedEnvelope;
	}
	static is(value: unknown): value is SealedSignInSeed {
		return typeof value === 'object' && value !== null && #sealedEnvelope in value;
	}
	static async seal(input: SealInput): Promise<SealedSignInSeed> {
		const { pqCrypto } = input;
		const seed = input.seed ?? pqCrypto.randomBytes(32);
		try {
			if (seed.length !== 32) throw new Error('Invalid sealing inputs');
			const privateKey = await pqCrypto.importMlDsa65Seed(seed);
			const raw = await pqCrypto.deriveMlDsa65PublicKey(privateKey);
			return await SealedSignInSeed.#sealVerified(input, seed, raw);
		} finally {
			seed.fill(0);
		}
	}
	static rewrap(input: UnwrapInput): Promise<RewrapResult> {
		return withVerifiedSigningSeed<RewrapResult>(input, async ({ seed, publicKey, stages }) => {
			try {
				const sealedSeed = await SealedSignInSeed.#sealVerified(
					{
						pqCrypto: input.pqCrypto,
						kekDocument: input.kekDocument,
						kid: input.row.kid,
						dbIdentity: input.expectedDbIdentity,
					},
					seed,
					publicKey,
				);
				return { ok: true, sealedSeed, stages };
			} catch {
				return {
					ok: false,
					reason: 'kek-unavailable',
					failedStage: 'kek-lookup-attempted',
					stages,
				};
			}
		});
	}
	static async #sealVerified(
		input: KeyEnvironment & Scope,
		seed: SigningBytes,
		raw: SigningBytes,
	): Promise<SealedSignInSeed> {
		const { pqCrypto, kid, dbIdentity } = input;
		const entry = input.kekDocument.find((item) => item.role === 'write');
		if (!entry) throw new Error('Invalid sealing inputs');
		const kekId = entry.kek_id;
		const aad = buildSignInEnvelopeV1Aad({ kid, dbIdentity, kekId });
		const key = await importKek(pqCrypto, entry);
		const nonce = pqCrypto.randomBytes(12);
		const ciphertext = await pqCrypto.encryptAes256Gcm({ key, nonce, aad, data: seed });
		if (raw.length !== 1952 || nonce.length !== 12 || ciphertext.length !== 48)
			throw new Error('Incorrect signing key dimensions');
		const envelope = new Uint8Array([1, 1, 36, ...encoder.encode(kekId), ...nonce, ...ciphertext]);
		return new SealedSignInSeed(sealAuthority, {
			kid,
			dbIdentity,
			kekId,
			keyPurpose: purpose,
			algorithm: mlDsa65Algorithm,
			publicKeyB64url: encodeSigningBytes(raw),
			wrappedSeedB64url: encodeSigningBytes(envelope),
		});
	}
}
export function sealSignInSigningSeed(input: SealInput): Promise<SealedSignInSeed> {
	return SealedSignInSeed.seal(input);
}
export function isSealedSignInSeed(value: unknown): value is SealedSignInSeed {
	return SealedSignInSeed.is(value);
}
export const signInUnwrapStages = [
	'row-scope-checked',
	'length-checked',
	'fixed-header-checked',
	'header-kek-id-parsed',
	'row-kek-id-matched',
	'aad-built',
	'kek-lookup-attempted',
	'aead-opened',
	'key-derived',
	'public-key-compared',
] as const;
export type SignInUnwrapStage = (typeof signInUnwrapStages)[number];
export type StoredSigningSeed = Omit<SealedRow, 'wrappedSeedB64url' | 'kekId'> & {
	readonly wrappedSeedB64url: string | null;
	readonly kekId: string | null;
};
export type UnwrapResult = { readonly stages: readonly SignInUnwrapStage[] } & (
	| { ok: true; privateKey: MlDsa65PrivateKeyHandle; publicKey: SigningBytes }
	| {
			ok: false;
			reason: 'kek-unavailable' | 'signing-key-tampered';
			failedStage: SignInUnwrapStage;
	  }
);
interface UnwrapInput extends KeyEnvironment {
	readonly row: StoredSigningSeed;
	readonly expectedDbIdentity: string;
}
type UnwrapFailure = Extract<UnwrapResult, { ok: false }>;
export type RewrapResult =
	| UnwrapFailure
	| {
			readonly ok: true;
			readonly sealedSeed: SealedSignInSeed;
			readonly stages: readonly SignInUnwrapStage[];
	  };
export function rewrapSignInSigningSeed(input: UnwrapInput): Promise<RewrapResult> {
	return SealedSignInSeed.rewrap(input);
}
export function unwrapAndDeriveSignInKey(input: UnwrapInput): Promise<UnwrapResult> {
	return withVerifiedSigningSeed<UnwrapResult>(input, ({ privateKey, publicKey, stages }) => ({
		ok: true,
		privateKey,
		publicKey,
		stages,
	}));
}
interface VerifiedSeed {
	readonly seed: SigningBytes;
	readonly privateKey: MlDsa65PrivateKeyHandle;
	readonly publicKey: SigningBytes;
	readonly stages: readonly SignInUnwrapStage[];
}
async function withVerifiedSigningSeed<TResult>(
	input: UnwrapInput,
	consume: (verified: VerifiedSeed) => TResult | Promise<TResult>,
): Promise<TResult | UnwrapFailure> {
	const { row, pqCrypto } = input;
	const stages: SignInUnwrapStage[] = [];
	let failedStage: SignInUnwrapStage = 'row-scope-checked';
	function attempt(stage: SignInUnwrapStage): void {
		stages.push(stage);
		failedStage = stage;
	}
	let seed: SigningBytes | undefined;
	try {
		attempt('row-scope-checked');
		if (
			row.dbIdentity !== input.expectedDbIdentity ||
			row.algorithm !== mlDsa65Algorithm ||
			row.keyPurpose !== purpose
		)
			throw new Error();
		attempt('length-checked');
		if (row.wrappedSeedB64url?.length !== 132) throw new Error();
		const bytes = decodeSigningBytes(row.wrappedSeedB64url);
		if (bytes.length !== 99) throw new Error();
		attempt('fixed-header-checked');
		if (bytes[0] !== 1 || bytes[1] !== 1 || bytes[2] !== 36) throw new Error();
		attempt('header-kek-id-parsed');
		const kekId = keyId.parse(signingAscii(bytes.subarray(3, 39)));
		attempt('row-kek-id-matched');
		if (kekId !== row.kekId) throw new Error();
		attempt('aad-built');
		const aad = buildSignInEnvelopeV1Aad({ ...row, kekId });
		attempt('kek-lookup-attempted');
		const entry = input.kekDocument.find((item) => item.kek_id === kekId);
		if (!entry) return { ok: false, reason: 'kek-unavailable', failedStage, stages };
		const key = await importKek(pqCrypto, entry);
		attempt('aead-opened');
		seed = await pqCrypto.decryptAes256Gcm({
			key,
			nonce: bytes.subarray(39, 51),
			aad,
			data: bytes.subarray(51),
		});
		if (seed.length !== 32) throw new Error();
		attempt('key-derived');
		const privateKey = await pqCrypto.importMlDsa65Seed(seed);
		const publicKey = await pqCrypto.deriveMlDsa65PublicKey(privateKey);
		attempt('public-key-compared');
		if (
			publicKey.length !== 1952 ||
			!equalSigningBytes(publicKey, decodeSigningBytes(row.publicKeyB64url))
		)
			throw new Error();
		// Wait for encryption to finish before the finally block wipes the decrypted bytes.
		return await consume({ seed, privateKey, publicKey, stages });
	} catch {
		return { ok: false, reason: 'signing-key-tampered', failedStage, stages };
	} finally {
		seed?.fill(0);
	}
}
