import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

/**
 * `OrgVaultDO` on real workerd Durable Object SQLite (`ctx.storage.sql`), restarted over the
 * same persisted state: boot verification, wrong-KEK refusal on reopen, conditional purge,
 * refresh lease fencing and the KEK rotation floor. Synthetic keys and identities only.
 */
const orgA = '01900000-0000-7000-8000-0000000000a0';
const alice = '01900000-0000-7000-8000-00000000a11c';
const connector = '01900000-0000-7000-8000-00000000c0c0';
const account = '01900000-0000-7000-8000-00000000acc1';
const nowMs = 1_800_000_000_000;
const accessToken = 'do-access-token-sentinel';

function syntheticKey(seed: number): string {
	const bytes = Buffer.alloc(32);
	for (let index = 0; index < 32; index += 1) bytes[index] = (seed * 31 + index * 7) % 256;
	return bytes.toString('base64url');
}
function keyRing(writeGen: number, writeSeed: number, readGens: readonly number[] = []): string {
	return JSON.stringify({
		writeKey: { kekId: `kek-${writeGen}`, kekGen: writeGen, key: syntheticKey(writeSeed) },
		readKeys: readGens.map((gen) => ({ kekId: `kek-${gen}`, kekGen: gen, key: syntheticKey(gen) })),
	});
}
function uuid(sequence: number): string {
	return `01900000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
}

let proofScript: string;
let productionScript: string;
let persistDirectory: string;

async function bundle(entry: string): Promise<string> {
	const result = await build({
		entryPoints: [entry],
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'browser',
		conditions: ['workerd', 'worker', 'browser'],
		external: ['cloudflare:workers', 'node:*'],
	});
	const script = result.outputFiles[0]?.text;
	if (script === undefined) throw new Error(`Missing bundle for ${entry}`);
	return script;
}

beforeAll(async () => {
	[proofScript, productionScript] = await Promise.all([
		bundle('packages/tool-vault-cloudflare/src/test-fixtures/org-vault-proof-entrypoint.ts'),
		bundle('packages/tool-vault-cloudflare/src/index.ts'),
	]);
	persistDirectory = await mkdtemp(path.join(tmpdir(), 'org-vault-do-'));
});
afterAll(async () => {
	await rm(persistDirectory, { recursive: true, force: true });
});

interface VaultRuntime {
	command(kind: string, props?: Record<string, unknown>): Promise<Record<string, unknown>>;
	/** The production entry's HTTP status for `pathname` (any method, any caller). */
	productionStatus(pathname: string): Promise<number>;
	dispose(): Promise<void>;
}

const resultSchema = z.object({ result: z.union([z.record(z.string(), z.unknown()), z.string()]) });

async function startVault(kekRing: string): Promise<VaultRuntime> {
	const converted = convertV4MiniflareOptions({
		workers: [
			{
				name: 'vault-proof',
				script: proofScript,
				modules: true,
				compatibilityDate: '2026-08-15',
				bindings: { MCP_VAULT_KEKS: kekRing },
				durableObjects: { ORG_VAULT: { className: 'OrgVaultDO', useSQLite: true } },
			},
			{
				name: 'vault-production',
				script: productionScript,
				modules: true,
				compatibilityDate: '2026-08-15',
				bindings: { MCP_VAULT_KEKS: kekRing },
				durableObjects: { ORG_VAULT: { className: 'OrgVaultDO', useSQLite: true } },
			},
		],
	});
	// The persisted Durable Object SQLite survives `dispose()`; the next runtime reopens it.
	const runtime = new Miniflare({ ...converted, resourcePersistencePath: persistDirectory });
	const proof = await runtime.getWorker('vault-proof');
	const production = await runtime.getWorker('vault-production');
	return {
		command: async (kind, props) => {
			const response = await proof.fetch('https://vault.invalid/__org-vault', {
				method: 'POST',
				body: JSON.stringify({
					orgId: orgA,
					command: { kind, ...(props === undefined ? {} : { props }) },
				}),
			});
			const text = await response.text();
			if (response.status !== 200) throw new Error(`proof command ${kind} failed: ${text}`);
			const parsed = resultSchema.parse(JSON.parse(text)).result;
			return typeof parsed === 'string' ? { value: parsed } : parsed;
		},
		productionStatus: async (pathname) => {
			const response = await production.fetch(`https://vault.invalid${pathname}`);
			await response.body?.cancel();
			return response.status;
		},
		dispose: async () => {
			await runtime.dispose();
		},
	};
}

async function withVault<Result>(
	kekRing: string,
	work: (vault: VaultRuntime) => Promise<Result>,
): Promise<Result> {
	const vault = await startVault(kekRing);
	try {
		return await work(vault);
	} finally {
		await vault.dispose();
	}
}

async function seedGeneration(
	vault: VaultRuntime,
	ceremonySequence: number,
	targetGeneration: number,
	token: string,
): Promise<void> {
	const created = await vault.command('createOAuthCeremony', {
		ceremonyId: uuid(ceremonySequence),
		personId: alice,
		connectorId: connector,
		accountId: account,
		expectedPriorGeneration: targetGeneration - 1,
		targetGeneration,
		pkceVerifier: 'synthetic-verifier',
		expiresAtMs: nowMs + 900_000,
		nowMs,
	});
	expect(created).toMatchObject({ ok: true });
	const sealedState = z.object({ sealedState: z.string() }).parse(created).sealedState;
	expect(
		await vault.command('consumeOAuthCeremony', { sealedState, sessionPersonId: alice, nowMs }),
	).toMatchObject({ ok: true });
	expect(
		await vault.command('stageOAuthCeremonyResult', {
			ceremonyId: uuid(ceremonySequence),
			material: {
				ownerPersonId: alice,
				providerSubject: 'linear-user-42',
				allowedHosts: ['api.linear.example'],
				tokenType: 'Bearer',
				accessToken: token,
				refreshToken: `refresh-${token}`,
				accessExpiresAtMs: nowMs + 3_600_000,
			},
		}),
	).toMatchObject({ ok: true });
	expect(
		await vault.command('promoteOAuthCeremonyResult', {
			ceremonyId: uuid(ceremonySequence),
			nowMs,
		}),
	).toMatchObject({
		ok: true,
		outcome: 'promoted',
	});
}

function unlockProps(generation: number): Record<string, unknown> {
	return {
		accountId: account,
		accountGeneration: generation,
		allowedHosts: ['api.linear.example'],
		targetHost: 'api.linear.example',
	};
}

describe('OrgVaultDO on workerd Durable Object SQLite', () => {
	it('exposes no public HTTP on the production entry', async () => {
		await withVault(keyRing(1, 1), async (vault) => {
			const statuses = await Promise.all(
				['/', '/__org-vault', '/internal/mcp-portal'].map(
					async (pathname) => await vault.productionStatus(pathname),
				),
			);
			expect(statuses).toEqual([404, 404, 404]);
		});
	});

	it('boots, seeds through the ceremony saga and unlocks after a restart on persisted state', async () => {
		await withVault(keyRing(1, 1), async (vault) => {
			expect(await vault.command('bootStatus')).toMatchObject({ ok: true, status: 'initialized' });
			await seedGeneration(vault, 1, 1, accessToken);
		});
		await withVault(keyRing(1, 1), async (vault) => {
			expect(await vault.command('bootStatus')).toMatchObject({ ok: true, status: 'ready' });
			expect(await vault.command('unlockForArmedDispatch', unlockProps(1))).toMatchObject({
				ok: true,
				credential: { tokenType: 'Bearer', accessToken, credentialVersion: 1 },
			});
		});
	});

	it('refuses every operation when the persisted store is reopened with the wrong KEK', async () => {
		await withVault(keyRing(1, 99), async (vault) => {
			expect(await vault.command('bootStatus')).toEqual({
				ok: false,
				reason: 'kek_verifier_mismatch',
			});
			expect(await vault.command('unlockForArmedDispatch', unlockProps(1))).toEqual({
				ok: false,
				reason: 'vault_boot_refused',
				bootRefusal: 'kek_verifier_mismatch',
			});
			expect(
				await vault.command('purgeCredential', {
					accountId: account,
					disconnectGeneration: 9,
					nowMs,
				}),
			).toEqual({ ok: false, reason: 'vault_boot_refused', bootRefusal: 'kek_verifier_mismatch' });
		});
		// The refused boot changed nothing: the right key still opens the same credential.
		await withVault(keyRing(1, 1), async (vault) => {
			expect(await vault.command('unlockForArmedDispatch', unlockProps(1))).toMatchObject({
				ok: true,
			});
		});
	});

	it('leaves a newer generation untouched when a held older purge arrives late', async () => {
		await withVault(keyRing(1, 1), async (vault) => {
			await seedGeneration(vault, 2, 2, 'reconnected-token');
			expect(
				await vault.command('purgeCredential', {
					accountId: account,
					disconnectGeneration: 1,
					nowMs,
				}),
			).toEqual({ value: 'superseded_no_op' });
			expect(await vault.command('unlockForArmedDispatch', unlockProps(2))).toMatchObject({
				ok: true,
				credential: { accessToken: 'reconnected-token' },
			});
		});
	});

	it('fences a stalled refresher whose lease was taken over', async () => {
		await withVault(keyRing(1, 1), async (vault) => {
			const lease = (refreshLeaseId: string, at: number): Promise<Record<string, unknown>> =>
				vault.command('acquireRefreshLease', {
					accountId: account,
					accountGeneration: 2,
					refreshLeaseId,
					leaseDurationMs: 1_000,
					nowMs: at,
				});
			const write = (refreshLeaseId: string, token: string): Promise<Record<string, unknown>> =>
				vault.command('writeRefreshedCredential', {
					accountId: account,
					accountGeneration: 2,
					refreshLeaseId,
					refreshed: { accessToken: token, refreshToken: null, accessExpiresAtMs: null },
					nowMs: nowMs + 5_000,
				});
			expect(await lease(uuid(70), nowMs)).toEqual({ value: 'acquired' });
			expect(await lease(uuid(71), nowMs + 500)).toEqual({ value: 'busy' });
			expect(await lease(uuid(71), nowMs + 2_000)).toEqual({ value: 'acquired' });
			expect(await write(uuid(70), 'stale-token')).toEqual({ ok: false, reason: 'lease_lost' });
			expect(await write(uuid(71), 'fresh-token')).toEqual({ ok: true, credentialVersion: 2 });
			expect(await vault.command('unlockForArmedDispatch', unlockProps(2))).toMatchObject({
				ok: true,
				credential: { accessToken: 'fresh-token', credentialVersion: 2 },
			});
		});
	});

	it('rotates to a newer KEK across all rows and then refuses the stale ring', async () => {
		await withVault(keyRing(2, 2, [1]), async (vault) => {
			expect(await vault.command('bootStatus')).toMatchObject({
				ok: true,
				status: 'rotation_started',
			});
			expect(await vault.command('sweepKekRotation', { batchSize: 10, nowMs })).toMatchObject({
				ok: true,
				completed: true,
				rewrapped: { credentials: 1 },
			});
			expect(await vault.command('unlockForArmedDispatch', unlockProps(2))).toMatchObject({
				ok: true,
			});
		});
		await withVault(keyRing(1, 1), async (vault) => {
			expect(await vault.command('bootStatus')).toEqual({ ok: false, reason: 'stale_writer' });
		});
	});
});
