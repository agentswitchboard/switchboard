import { execFile } from 'node:child_process';

import {
	createPersonProofKey,
	decodeSigningBytes,
	encodeSigningBytes,
	importPersonProofKeyFromSeedBytes,
	type SigningBytes,
	type PersonProofKey,
	type PersonProofCrypto,
} from '@agent-collaboration/sign-in-core';
import { z } from 'zod';

/** The fleet CLI's key and its key-bound refresh credential (t15e): both or neither. */
export interface FleetCliCredential {
	readonly key: PersonProofKey;
	readonly refreshToken: string;
}

/**
 * Where the fleet CLI keeps that credential: the macOS Keychain,
 * otherwise memory for this one command. Never a file.
 */
export interface ProofKeyStore {
	readonly custody: 'keychain' | 'memory';
	/** A fresh non-extractable key owned by this store. */
	readonly createKey: () => Promise<PersonProofKey>;
	readonly load: () => Promise<FleetCliCredential | null>;
	readonly save: (credential: FleetCliCredential) => Promise<void>;
	readonly remove: () => Promise<void>;
}

export function createMemoryProofKeyStore(crypto: PersonProofCrypto): ProofKeyStore {
	let held: FleetCliCredential | null = null;
	return {
		custody: 'memory',
		createKey: async () => createPersonProofKey(crypto),
		load: async () => held,
		save: async (credential) => {
			held = credential;
		},
		remove: async () => {
			held = null;
		},
	};
}

/** One `/usr/bin/security` invocation; a secret only ever travels in `stdin`. */
export type SecurityCommandRunner = (props: {
	readonly args: readonly string[];
	readonly stdin?: string;
}) => Promise<{ readonly exitCode: number; readonly stdout: string }>;

export const nodeSecurityCommandRunner: SecurityCommandRunner = async ({ args, stdin }) =>
	new Promise((resolveRun) => {
		const child = execFile(
			'/usr/bin/security',
			[...args],
			{ encoding: 'utf8', maxBuffer: 1024 * 1024 },
			(error, stdout) => {
				const code = error === null ? 0 : typeof error.code === 'number' ? error.code : Number.NaN;
				resolveRun({ exitCode: Number.isNaN(code) ? 1 : code, stdout });
			},
		);
		child.stdin?.end(stdin ?? '');
	});

export const fleetCliKeychainService = 'dev.switchboard.fleet-cli';
/** `security find-generic-password`: no such item. */
const itemNotFound = 44;
export class KeychainUnavailableError extends Error {}
export class LegacyOrInvalidProofKeyRecordError extends Error {
	constructor() {
		super(
			'The saved fleet CLI credential uses an unsupported or legacy key format and cannot be used. Run fleet-login again.',
		);
	}
}
const keychainValueSchema = z.strictObject({
	keyAlgorithm: z.literal('ML-DSA-65'),
	mlDsa65Seed: z.string().length(43),
	refreshToken: z.string().min(1),
});

function decodeCredential(stored: string): {
	readonly seed: SigningBytes;
	readonly refreshToken: string;
} {
	try {
		const bytes = decodeSigningBytes(stored);
		try {
			const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
			const record = keychainValueSchema.parse(JSON.parse(text));
			const seed = decodeSigningBytes(record.mlDsa65Seed);
			if (seed.length !== 32) {
				seed.fill(0);
				throw new LegacyOrInvalidProofKeyRecordError();
			}
			return { seed, refreshToken: record.refreshToken };
		} finally {
			bytes.fill(0);
		}
	} catch (error) {
		if (error instanceof LegacyOrInvalidProofKeyRecordError) throw error;
		throw new LegacyOrInvalidProofKeyRecordError();
	}
}

/** A word `security -i` reads as one token: base64url and URL characters, never a quote. */
function quotedWord(value: string): string {
	if (!/^[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%|-]+$/u.test(value) || value.includes("'"))
		throw new Error('Keychain names must be plain URL characters');
	return `"${value}"`;
}

/**
 * One generic-password item per issuer and client. Only the store retains seeds for rotation.
 */
interface KeychainOptions {
	readonly runner: SecurityCommandRunner;
	readonly crypto: PersonProofCrypto;
	readonly issuer: string;
	readonly clientId: string;
	readonly service?: string;
}
export function createMacosKeychainProofKeyStore(props: KeychainOptions): ProofKeyStore {
	return keychainWithSeedCustody(props);
}
function keychainWithSeedCustody(
	props: KeychainOptions,
): ProofKeyStore & { readonly discardSeeds: () => void } {
	const seeds = new WeakMap<PersonProofKey, Uint8Array>();
	const liveSeeds = new Set<Uint8Array>();
	function discardSeeds(keep?: Uint8Array): void {
		for (const other of liveSeeds) {
			if (other === keep) continue;
			other.fill(0);
			liveSeeds.delete(other);
		}
	}
	async function register(seed: SigningBytes): Promise<PersonProofKey> {
		try {
			const key = await importPersonProofKeyFromSeedBytes(props.crypto, seed);
			seeds.set(key, seed);
			liveSeeds.add(seed);
			return key;
		} catch (error) {
			seed.fill(0);
			throw error;
		}
	}
	const service = props.service ?? fleetCliKeychainService;
	const account = `${props.issuer}|${props.clientId}`;
	async function readItem(): Promise<string | null> {
		const found = await props.runner({
			args: ['find-generic-password', '-s', service, '-a', account, '-w'],
		});
		if (found.exitCode === itemNotFound) return null;
		if (found.exitCode !== 0) throw new KeychainUnavailableError('Keychain read failed');
		return found.stdout.replace(/\r?\n$/u, '');
	}
	return {
		custody: 'keychain',
		discardSeeds: () => discardSeeds(),
		createKey: async () => register(props.crypto.randomBytes(32)),
		async load(): Promise<FleetCliCredential | null> {
			const stored = await readItem();
			if (stored === null) return null;
			const { seed, refreshToken } = decodeCredential(stored);
			return { key: await register(seed), refreshToken };
		},
		async save({ key, refreshToken }): Promise<void> {
			const seed = seeds.get(key);
			if (!seed || !liveSeeds.has(seed))
				throw new Error('Proof key does not belong to this Keychain store');
			const value = Buffer.from(
				JSON.stringify(
					keychainValueSchema.parse({
						keyAlgorithm: 'ML-DSA-65',
						mlDsa65Seed: encodeSigningBytes(seed),
						refreshToken,
					}),
				),
			).toString('base64url');
			// `security -i` reads the command from stdin, so the value never enters argv.
			const added = await props.runner({
				args: ['-i'],
				stdin: `add-generic-password -U -s ${quotedWord(service)} -a ${quotedWord(account)} -w ${quotedWord(value)}\n`,
			});
			// `-i` can exit 0 when its inner command fails: the readback is the proof of the write.
			if (added.exitCode !== 0 || (await readItem()) !== value)
				throw new KeychainUnavailableError('Keychain write failed');
			discardSeeds(seed);
		},
		async remove(): Promise<void> {
			try {
				const removed = await props.runner({
					args: ['delete-generic-password', '-s', service, '-a', account],
				});
				if (removed.exitCode !== 0 && removed.exitCode !== itemNotFound)
					throw new KeychainUnavailableError('Keychain delete failed');
			} finally {
				discardSeeds();
			}
		},
	};
}

/**
 * The Keychain on macOS, otherwise memory with a warning. A Keychain failure in the middle of a
 * command also falls back to memory for the rest of that command, with the same warning.
 */
export function selectProofKeyStore(props: {
	readonly platform: NodeJS.Platform;
	readonly memoryOnly: boolean;
	readonly runner: SecurityCommandRunner;
	readonly crypto: PersonProofCrypto;
	readonly issuer: string;
	readonly clientId: string;
	readonly warn: (message: string) => void;
}): ProofKeyStore {
	const warning =
		'Holding the fleet key and refresh credential in memory for this command only; the next command signs in again.';
	if (props.memoryOnly || props.platform !== 'darwin') {
		props.warn(warning);
		return createMemoryProofKeyStore(props.crypto);
	}
	const keychain = keychainWithSeedCustody(props);
	let fallback: ProofKeyStore | null = null;
	function memory(): ProofKeyStore {
		if (fallback === null) {
			keychain.discardSeeds();
			props.warn(`The macOS Keychain is unavailable. ${warning}`);
			fallback = createMemoryProofKeyStore(props.crypto);
		}
		return fallback;
	}
	return {
		get custody(): ProofKeyStore['custody'] {
			return fallback === null ? 'keychain' : 'memory';
		},
		createKey: async () => (fallback ?? keychain).createKey(),
		async load(): Promise<FleetCliCredential | null> {
			if (fallback !== null) return fallback.load();
			try {
				return await keychain.load();
			} catch (error) {
				if (!(error instanceof KeychainUnavailableError)) throw error;
				return memory().load();
			}
		},
		async save(credential): Promise<void> {
			if (fallback !== null) return fallback.save(credential);
			try {
				await keychain.save(credential);
			} catch (error) {
				if (!(error instanceof KeychainUnavailableError)) throw error;
				await memory().save(credential);
			}
		},
		async remove(): Promise<void> {
			if (fallback !== null) return fallback.remove();
			try {
				await keychain.remove();
			} catch (error) {
				if (!(error instanceof KeychainUnavailableError)) throw error;
				await memory().remove();
			}
		},
	};
}
