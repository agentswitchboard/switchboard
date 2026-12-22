import * as fs from 'node:fs/promises';

import {
	bindPersonProofCrypto,
	createPersonProofKey,
	type PersonProofCrypto,
	personProofKeyThumbprint,
} from '@agent-collaboration/sign-in-core';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { readAuthTarget } from '#sign-in-owner-cli/auth-target';
import { nodeFleetCliEnvironment } from '#sign-in-owner-cli/fleet/fleet-cli-commands';
import {
	createMacosKeychainProofKeyStore,
	LegacyOrInvalidProofKeyRecordError,
	selectProofKeyStore,
	type SecurityCommandRunner,
} from '#sign-in-owner-cli/fleet/proof-key-store';
import { authorizeThroughLoopback } from '#sign-in-owner-cli/loopback-authorization';
import { runOwnerCli } from '#sign-in-owner-cli/owner-cli';

vi.mock('#sign-in-owner-cli/auth-target', { spy: true });
vi.mock('#sign-in-owner-cli/loopback-authorization', { spy: true });
vi.mock('node:fs/promises', { spy: true });
afterEach(() => vi.clearAllMocks());

/**
 * A stand-in for `/usr/bin/security` over one in-memory keychain. It reads `-i` commands from
 * stdin with the real tool's double-quote words; the real tool's framing is proven by the
 * bounded macOS integration test, not here.
 */
function fakeSecurity(): {
	readonly runner: SecurityCommandRunner;
	readonly calls: { readonly args: readonly string[]; readonly stdin: string }[];
	readonly items: Map<string, string>;
} {
	const items = new Map<string, string>();
	const calls: { readonly args: readonly string[]; readonly stdin: string }[] = [];
	const runner: SecurityCommandRunner = async ({ args, stdin }) => {
		calls.push({ args, stdin: stdin ?? '' });
		const option = (list: readonly string[], flag: string): string =>
			list[list.indexOf(flag) + 1] ?? '';
		if (args[0] === '-i') {
			const words = [...(stdin ?? '').matchAll(/"([^"]*)"|(\S+)/gu)].map(
				(match) => match[1] ?? match[2] ?? '',
			);
			if (words[0] !== 'add-generic-password') return { exitCode: 1, stdout: '' };
			items.set(`${option(words, '-s')}\n${option(words, '-a')}`, option(words, '-w'));
			return { exitCode: 0, stdout: '' };
		}
		const key = `${option(args, '-s')}\n${option(args, '-a')}`;
		if (args[0] === 'find-generic-password') {
			const value = items.get(key);
			return value === undefined
				? { exitCode: 44, stdout: '' }
				: { exitCode: 0, stdout: `${value}\n` };
		}
		if (args[0] === 'delete-generic-password')
			return { exitCode: items.delete(key) ? 0 : 44, stdout: '' };
		return { exitCode: 1, stdout: '' };
	};
	return { runner, calls, items };
}

it('round-trips the key and refresh credential exactly, with the secret only on stdin', async (): Promise<void> => {
	// Arrange
	const security = fakeSecurity();
	const store = createMacosKeychainProofKeyStore({
		runner: security.runner,
		crypto: bindPersonProofCrypto(globalThis.crypto),
		issuer: 'https://sign-in.example.invalid',
		clientId: 'owner-fleet-cli',
	});
	const key = await store.createKey();
	// Act
	await store.save({ key, refreshToken: 'refresh-credential-1' });
	const loaded = await store.load();
	// Assert
	expect(loaded?.refreshToken).toBe('refresh-credential-1');
	expect(
		loaded === null ? null : await personProofKeyThumbprint(globalThis.crypto, loaded.key),
	).toBe(await personProofKeyThumbprint(globalThis.crypto, key));
	const value = [...security.items.values()][0] ?? '';
	const stored = z
		.strictObject({
			keyAlgorithm: z.literal('ML-DSA-65'),
			mlDsa65Seed: z.string().length(43),
			refreshToken: z.literal('refresh-credential-1'),
		})
		.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
	const bytes = Buffer.from(stored.mlDsa65Seed, 'base64url');
	expect(bytes).toHaveLength(32);
	expect(bytes.toString('base64url')).toBe(stored.mlDsa65Seed);
	expect(Object.keys(stored).toSorted()).toEqual(['keyAlgorithm', 'mlDsa65Seed', 'refreshToken']);
	for (const secret of [value, 'refresh-credential-1', String(stored.mlDsa65Seed)])
		for (const call of security.calls) expect(call.args.join(' ')).not.toContain(secret);
	expect(security.calls.filter((call) => call.stdin.includes(value))).toHaveLength(1);
	expect([...security.items.keys()]).toEqual([
		'dev.switchboard.fleet-cli\nhttps://sign-in.example.invalid|owner-fleet-cli',
	]);
});

it('keeps each issuer and client apart: one namespace never reads another', async (): Promise<void> => {
	const security = fakeSecurity();
	const store = (
		issuer: string,
		clientId: string,
	): ReturnType<typeof createMacosKeychainProofKeyStore> =>
		createMacosKeychainProofKeyStore({
			runner: security.runner,
			crypto: bindPersonProofCrypto(globalThis.crypto),
			issuer,
			clientId,
		});
	const owner = store('https://a.example.invalid', 'owner-fleet-cli');
	await owner.save({ key: await owner.createKey(), refreshToken: 'only-a' });
	expect(await store('https://b.example.invalid', 'owner-fleet-cli').load()).toBeNull();
	expect(await store('https://a.example.invalid', 'other-client').load()).toBeNull();
	expect((await owner.load())?.refreshToken).toBe('only-a');
	await owner.remove();
	expect(await owner.load()).toBeNull();
});

it.each([
	{ name: 'off macOS', platform: 'linux' as const, memoryOnly: false },
	{ name: 'with --memory-only', platform: 'darwin' as const, memoryOnly: true },
])(
	'holds the credential in memory $name, warns once and touches neither Keychain nor files',
	async ({ platform, memoryOnly }): Promise<void> => {
		const security = fakeSecurity();
		const warnings: string[] = [];
		const store = selectProofKeyStore({
			platform,
			memoryOnly,
			runner: security.runner,
			crypto: bindPersonProofCrypto(globalThis.crypto),
			issuer: 'https://sign-in.example.invalid',
			clientId: 'owner-fleet-cli',
			warn: (message) => warnings.push(message),
		});
		const key = await store.createKey();
		await store.save({ key, refreshToken: 'memory-only' });
		expect(store.custody).toBe('memory');
		expect(key.privateKey.extractable).toBe(false);
		expect((await store.load())?.refreshToken).toBe('memory-only');
		expect(warnings).toHaveLength(1);
		expect(security.calls).toEqual([]);
		expect(vi.mocked(fs.writeFile)).not.toHaveBeenCalled();
		expect(vi.mocked(fs.open)).not.toHaveBeenCalled();
	},
);

it('falls back to memory with the warning when the Keychain read fails, before any key exists', async (): Promise<void> => {
	const warnings: string[] = [];
	const failing: SecurityCommandRunner = async () => ({ exitCode: 51, stdout: '' });
	const store = selectProofKeyStore({
		platform: 'darwin',
		memoryOnly: false,
		runner: failing,
		crypto: bindPersonProofCrypto(globalThis.crypto),
		issuer: 'https://sign-in.example.invalid',
		clientId: 'owner-fleet-cli',
		warn: (message) => warnings.push(message),
	});
	expect(await store.load()).toBeNull();
	const key = await store.createKey();
	await store.save({ key, refreshToken: 'fallback' });
	expect(store.custody).toBe('memory');
	expect((await store.load())?.refreshToken).toBe('fallback');
	expect(warnings).toEqual([expect.stringContaining('The macOS Keychain is unavailable.')]);
	expect(vi.mocked(fs.writeFile)).not.toHaveBeenCalled();
});

it('a write the readback cannot see is a failed write, never a silent success', async (): Promise<void> => {
	const security = fakeSecurity();
	const lying: SecurityCommandRunner = async (call) =>
		call.args[0] === '-i' ? { exitCode: 0, stdout: '' } : security.runner(call);
	const store = createMacosKeychainProofKeyStore({
		runner: lying,
		crypto: bindPersonProofCrypto(globalThis.crypto),
		issuer: 'https://sign-in.example.invalid',
		clientId: 'owner-fleet-cli',
	});
	await expect(store.save({ key: await store.createKey(), refreshToken: 'x' })).rejects.toThrow(
		'Keychain write failed',
	);
});

it('when only the Keychain write fails, the key already made stays in memory for the command, non-extractable, with the warning', async (): Promise<void> => {
	// Arrange: reads work (no item yet); every write is refused.
	const security = fakeSecurity();
	const writeRefused: SecurityCommandRunner = async (call) =>
		call.args[0] === '-i' ? { exitCode: 51, stdout: '' } : security.runner(call);
	const warnings: string[] = [];
	const store = selectProofKeyStore({
		platform: 'darwin',
		memoryOnly: false,
		runner: writeRefused,
		crypto: bindPersonProofCrypto(globalThis.crypto),
		issuer: 'https://sign-in.example.invalid',
		clientId: 'owner-fleet-cli',
		warn: (message) => warnings.push(message),
	});
	// Act
	const before = await store.load();
	const key = await store.createKey();
	await store.save({ key, refreshToken: 'kept-in-memory' });
	// Assert
	expect(before).toBeNull();
	expect(key.privateKey.extractable).toBe(false);
	expect(store.custody).toBe('memory');
	expect((await store.load())?.refreshToken).toBe('kept-in-memory');
	expect(security.items.size).toBe(0);
	expect(warnings).toEqual([expect.stringContaining('The macOS Keychain is unavailable.')]);
	expect(vi.mocked(fs.writeFile)).not.toHaveBeenCalled();
});

it('a key loaded from the Keychain is saved again with its rotated refresh credential: same key, new credential, still Keychain, no warning', async (): Promise<void> => {
	// Arrange: one stand-in keychain; each fresh store instance stands for a later CLI run.
	const security = fakeSecurity();
	const warnings: string[] = [];
	const freshStore = (): ReturnType<typeof selectProofKeyStore> =>
		selectProofKeyStore({
			platform: 'darwin',
			memoryOnly: false,
			runner: security.runner,
			crypto: bindPersonProofCrypto(globalThis.crypto),
			issuer: 'https://sign-in.example.invalid',
			clientId: 'owner-fleet-cli',
			warn: (message) => warnings.push(message),
		});
	const signIn = freshStore();
	const key = await signIn.createKey();
	await signIn.save({ key, refreshToken: 'refresh-1' });
	// Act: the next store instance loads it and saves the rotated credential.
	const refresher = freshStore();
	const loaded = await refresher.load();
	if (loaded === null) throw new Error('Nothing loaded');
	await refresher.save({ key: loaded.key, refreshToken: 'refresh-2' });
	const following = await freshStore().load();
	// Assert
	expect(refresher.custody).toBe('keychain');
	expect(warnings).toEqual([]);
	expect(following?.refreshToken).toBe('refresh-2');
	expect(
		following === null ? null : await personProofKeyThumbprint(globalThis.crypto, following.key),
	).toBe(await personProofKeyThumbprint(globalThis.crypto, key));
});

const issuer = 'https://sign-in.example.invalid';
const clientId = 'owner-fleet-cli';
const proofCrypto = bindPersonProofCrypto(globalThis.crypto);
const legacy = Buffer.from(
	JSON.stringify({
		privateJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d: 'd' },
		refreshToken: 'old',
	}),
).toString('base64url');

function selected(
	runner: SecurityCommandRunner,
	crypto: PersonProofCrypto = proofCrypto,
): {
	readonly store: ReturnType<typeof selectProofKeyStore>;
	readonly warn: ReturnType<typeof vi.fn>;
} {
	const warn = vi.fn();
	const store = selectProofKeyStore({
		issuer,
		clientId,
		runner,
		crypto,
		platform: 'darwin',
		memoryOnly: false,
		warn,
	});
	return { store, warn };
}

it('refuses unsupported records without switching custody or leaking the record', async () => {
	for (const stored of [
		legacy,
		'',
		legacy + '=',
		Buffer.from([255]).toString('base64url'),
		Buffer.from('{').toString('base64url'),
		...['A'.repeat(42), 'A'.repeat(42) + 'B', 'A'.repeat(44)].map((mlDsa65Seed) =>
			Buffer.from(
				JSON.stringify({ keyAlgorithm: 'ML-DSA-65', refreshToken: 'old', mlDsa65Seed }),
			).toString('base64url'),
		),
	]) {
		const { store, warn } = selected(async () => ({ exitCode: 0, stdout: stored }));
		await expect(store.load()).rejects.toBeInstanceOf(LegacyOrInvalidProofKeyRecordError);
		expect(warn).not.toHaveBeenCalled();
		expect(store.custody).toBe('keychain');
	}
});

it('refuses foreign and superseded keys without writing a zero seed or switching custody', async () => {
	const security = fakeSecurity();
	const { store, warn } = selected(security.runner);
	const first = await store.createKey();
	const current = await store.createKey();
	await store.save({ key: current, refreshToken: 'current' });
	for (const key of [first, await createPersonProofKey(proofCrypto)])
		await expect(store.save({ key, refreshToken: 'stale' })).rejects.toThrow(
			'Proof key does not belong to this Keychain store',
		);
	expect((await store.load())?.refreshToken).toBe('current');
	expect(warn).not.toHaveBeenCalled();
});

it('keeps the current seed across saves and clears every seed on removal, including unsaved loads', async () => {
	const captured: Uint8Array[] = [];
	const { store } = selected(fakeSecurity().runner, {
		...proofCrypto,
		importMlDsa65Seed: async (seed) => {
			captured.push(seed);
			return proofCrypto.importMlDsa65Seed(seed);
		},
	});
	const key = await store.createKey();
	await store.save({ key, refreshToken: 'initial' });
	const saved = captured[0]?.slice();
	expect(saved?.some((byte) => byte !== 0)).toBe(true);
	const loaded = await store.load();
	if (!loaded) throw new Error('Expected a saved credential');
	await store.save({ ...loaded, refreshToken: 'rotated' });
	await store.save({ ...loaded, refreshToken: 'rotated-again' });
	expect(captured[0]).toEqual(new Uint8Array(32));
	expect(captured[1]).toEqual(saved);
	await store.load();
	expect(captured[2]).toEqual(saved);
	await store.remove();
	expect(captured).toHaveLength(3);
	for (const seed of captured) expect(seed).toEqual(new Uint8Array(32));
});

it('clears retained seeds on OS write or delete failure and keeps only the signing handle on fallback', async () => {
	for (const operation of ['save', 'remove']) {
		const seed = new Uint8Array(32).fill(7);
		const { store, warn } = selected(async () => ({ exitCode: 51, stdout: '' }), {
			...proofCrypto,
			randomBytes: () => seed,
		});
		const key = await store.createKey();
		if (operation === 'save') await store.save({ key, refreshToken: 'refresh' });
		else await store.remove();
		expect(seed).toEqual(new Uint8Array(32));
		expect(warn).toHaveBeenCalledOnce();
		expect(store.custody).toBe('memory');
		if (operation === 'save') expect((await store.load())?.key).toBe(key);
	}
});

it('propagates programming errors from every operation', async () => {
	const failure = new Error('runner invariant');
	const { store, warn } = selected(async () => {
		throw failure;
	});
	await expect(store.load()).rejects.toBe(failure);
	await expect(store.save({ key: await store.createKey(), refreshToken: 'test' })).rejects.toBe(
		failure,
	);
	await expect(store.remove()).rejects.toBe(failure);
	expect(warn).not.toHaveBeenCalled();
});

it('prints just the legacy refusal and lets explicit fleet-login replace the old item', async () => {
	const security = fakeSecurity();
	const item = 'dev.switchboard.fleet-cli\n' + issuer + '|' + clientId;
	security.items.set(item, legacy);
	const { store, warn } = selected(security.runner);
	const environment = nodeFleetCliEnvironment({
		memoryOnly: false,
		noBrowser: true,
		openBrowser: async () => undefined,
	});
	const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
	const target = {
		issuer,
		organizationId: '019a3dce-2000-7000-8000-000000000001',
		workspaceId: '019a3dce-2000-7000-8000-000000000002',
		managementAudience: 'management',
		ownerCliClientId: 'owner',
		ownerCliRedirectUri: 'http://127.0.0.1/callback',
		gatewayUrl: 'https://gateway.invalid',
		centralAdminAudience: 'https://central.invalid/admin',
		centralPublicOrigin: 'https://central.invalid',
		ownerFleetCliClientId: clientId,
		tokenCachePath: 'unused',
	};
	vi.mocked(readAuthTarget).mockResolvedValue(target);
	vi.mocked(authorizeThroughLoopback).mockResolvedValue({
		code: 'code',
		redirectUri: target.ownerCliRedirectUri,
	});
	const run = async (command: string): Promise<number> =>
		runOwnerCli(['--target', 'fixture', command], {
			...environment,
			write: () => undefined,
			store: () => store,
			io: {
				...environment.io,
				now: () => 2_208_988_800_000,
				nextId: () => target.workspaceId,
				fetch: async (_input, init) => {
					const proof = new Headers(init?.headers).get('dpop') ?? '';
					const { jwk } = z
						.object({
							jwk: z.strictObject({
								alg: z.literal('ML-DSA-65'),
								kty: z.literal('AKP'),
								pub: z.string(),
							}),
						})
						.parse(
							JSON.parse(Buffer.from(proof.split('.')[0] ?? '', 'base64url').toString('utf8')),
						);
					const jkt = await personProofKeyThumbprint(proofCrypto, { publicJwk: jwk });
					const claims = {
						aud: target.centralAdminAudience,
						client_id: clientId,
						token_profile: 'person-fleet',
						cnf: { jkt },
					};
					return Response.json({
						access_token:
							'header.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature',
						refresh_token: 'new',
						token_type: 'DPoP',
					});
				},
			},
		});
	try {
		expect(await run('fleet-change-records')).toBe(1);
		expect(stderr.mock.calls).toEqual([
			[
				'The saved fleet CLI credential uses an unsupported or legacy key format and cannot be used. Run fleet-login again.\n',
			],
		]);
		expect(security.items.get(item)).toBe(legacy);
		expect(authorizeThroughLoopback).not.toHaveBeenCalled();
		expect(await run('fleet-login')).toBe(0);
		expect((await store.load())?.refreshToken).toBe('new');
		expect(warn).not.toHaveBeenCalled();
	} finally {
		stderr.mockRestore();
	}
});
