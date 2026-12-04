import { access, chmod, lstat, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createE2eHostProofBundlesGlobalSetup } from '#sign-in-test-support/test-fixtures/e2e-host-proof-bundles-global-setup';
import {
	loadProofBundles,
	prebuiltProofBundleManifestEnvVar,
	preparePrebuiltProofBundles,
	prepareProofBundles,
	proofBundleManifestSchema,
	proofDigest,
} from '#sign-in-test-support/test-fixtures/proof-bundle-artifacts';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const temporaryDirectories: string[] = [];

async function makeTempDirectory(prefix: string): Promise<string> {
	const directory = await mkdtemp(path.join(tmpdir(), prefix));
	temporaryDirectories.push(directory);
	return directory;
}

const prebuiltManifestReadSchema = z.strictObject({
	repositoryRoot: z.string().min(1),
	manifest: proofBundleManifestSchema,
});

afterEach(async (): Promise<void> => {
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

async function withRestoredProofEnv(work: () => Promise<void>): Promise<void> {
	const previousManifest = process.env.AUTH_PROOF_MANIFEST_FILE;
	const previousPrebuilt = process.env[prebuiltProofBundleManifestEnvVar];
	delete process.env.AUTH_PROOF_MANIFEST_FILE;
	delete process.env[prebuiltProofBundleManifestEnvVar];
	try {
		await work();
	} finally {
		if (previousManifest === undefined) delete process.env.AUTH_PROOF_MANIFEST_FILE;
		else process.env.AUTH_PROOF_MANIFEST_FILE = previousManifest;
		if (previousPrebuilt === undefined) delete process.env[prebuiltProofBundleManifestEnvVar];
		else process.env[prebuiltProofBundleManifestEnvVar] = previousPrebuilt;
	}
}

describe('e2e-host-proof-bundles-global-setup (integration)', (): void => {
	it('prepares private 0o700/0o600 prebuilt bundles, loads verified bytes with identity null, fails closed on tamper, and cleans up on teardown', async (): Promise<void> => {
		await withRestoredProofEnv(async (): Promise<void> => {
			const parentTempDir = await makeTempDirectory('proof-global-setup-parent-');
			const runSetup = createE2eHostProofBundlesGlobalSetup({ repositoryRoot, parentTempDir });
			const teardown = await runSetup();
			let tempDir: string | undefined;
			try {
				const manifestPath = process.env[prebuiltProofBundleManifestEnvVar];
				expect(manifestPath).toBeDefined();
				if (manifestPath === undefined) throw new Error('Expected prebuilt manifest path');
				tempDir = path.dirname(manifestPath);

				const dirStats = await lstat(tempDir);
				expect(dirStats.isDirectory()).toBe(true);
				expect(dirStats.mode & 0o777).toBe(0o700);

				const manifestStats = await lstat(manifestPath);
				expect(manifestStats.isFile()).toBe(true);
				expect(manifestStats.mode & 0o777).toBe(0o600);

				const parsed = prebuiltManifestReadSchema.parse(
					JSON.parse(await readFile(manifestPath, 'utf8')),
				);

				const loaded = await loadProofBundles(repositoryRoot);
				expect(loaded.identity).toBeNull();
				expect(proofDigest(loaded.auth)).toBe(parsed.manifest.auth.sha256);
				expect(proofDigest(loaded.productionAuth)).toBe(parsed.manifest.productionAuth.sha256);
				expect(proofDigest(loaded.gateway)).toBe(parsed.manifest.gateway.sha256);
				expect(proofDigest(loaded.productionGateway)).toBe(
					parsed.manifest.productionGateway.sha256,
				);

				// Tampering with a declared prebuilt module fails closed.
				await writeFile(parsed.manifest.auth.file, '// tampered\n', { mode: 0o600 });
				await expect(loadProofBundles(repositoryRoot)).rejects.toThrow(
					'Executed proof module differs from its declared artifact',
				);
			} finally {
				await teardown();
			}

			expect(process.env[prebuiltProofBundleManifestEnvVar]).toBeUndefined();
			if (tempDir !== undefined) {
				await expect(access(tempDir)).rejects.toThrow(/ENOENT/u);
			}
		});
	});

	it('gives AUTH_PROOF_MANIFEST_FILE precedence over AUTH_PROOF_PREBUILT_MANIFEST_FILE with non-null identity', async (): Promise<void> => {
		await withRestoredProofEnv(async (): Promise<void> => {
			const prebuiltDir = await makeTempDirectory('proof-precedence-prebuilt-');
			const explicitDir = await makeTempDirectory('proof-precedence-explicit-');
			await chmod(prebuiltDir, 0o700);
			await chmod(explicitDir, 0o700);

			const prebuiltManifestPath = await preparePrebuiltProofBundles(repositoryRoot, prebuiltDir);
			// Tamper with the prebuilt artifact so any accidental read of it would throw.
			await writeFile(path.join(prebuiltDir, 'auth.mjs'), '// broken prebuilt\n', { mode: 0o600 });

			const explicitManifest = await prepareProofBundles(repositoryRoot, explicitDir);
			const explicitManifestPath = path.join(explicitDir, 'manifest.json');
			await writeFile(explicitManifestPath, JSON.stringify(explicitManifest), {
				mode: 0o600,
				flag: 'wx',
			});

			process.env[prebuiltProofBundleManifestEnvVar] = prebuiltManifestPath;
			process.env.AUTH_PROOF_MANIFEST_FILE = explicitManifestPath;

			const loaded = await loadProofBundles(repositoryRoot);
			expect(loaded.identity).toEqual(explicitManifest);
			expect(proofDigest(loaded.auth)).toBe(explicitManifest.auth.sha256);
		});
	});

	it('falls back to building fresh modules when the prebuilt manifest targets a different repositoryRoot', async (): Promise<void> => {
		await withRestoredProofEnv(async (): Promise<void> => {
			const prebuiltDir = await makeTempDirectory('proof-mismatch-root-');
			const otherRoot = await makeTempDirectory('proof-other-checkout-');
			await chmod(prebuiltDir, 0o700);

			const manifest = await prepareProofBundles(repositoryRoot, prebuiltDir);
			// Tamper with the prebuilt artifact so reading it instead of falling back would throw.
			await writeFile(manifest.auth.file, '// tampered other-checkout artifact\n', { mode: 0o600 });
			const mismatchedPath = path.join(prebuiltDir, 'prebuilt-manifest.json');
			await writeFile(mismatchedPath, JSON.stringify({ repositoryRoot: otherRoot, manifest }), {
				mode: 0o600,
				flag: 'wx',
			});

			process.env[prebuiltProofBundleManifestEnvVar] = mismatchedPath;
			const loaded = await loadProofBundles(repositoryRoot);
			expect(loaded.identity).toBeNull();
			expect(proofDigest(loaded.auth)).toBe(manifest.auth.sha256);
		});
	});

	it('skips setup without creating directories when either manifest env var is already set', async (): Promise<void> => {
		await withRestoredProofEnv(async (): Promise<void> => {
			const parentTempDir = await makeTempDirectory('proof-skip-parent-');
			let prepareCalls = 0;
			const runSetup = createE2eHostProofBundlesGlobalSetup({
				repositoryRoot,
				parentTempDir,
				prepare: async (): Promise<string> => {
					prepareCalls += 1;
					throw new Error('prepare should not run');
				},
			});

			process.env.AUTH_PROOF_MANIFEST_FILE = '/existing/explicit-manifest.json';
			const teardownExplicit = await runSetup();
			await teardownExplicit();
			expect(process.env.AUTH_PROOF_MANIFEST_FILE).toBe('/existing/explicit-manifest.json');
			expect(process.env[prebuiltProofBundleManifestEnvVar]).toBeUndefined();

			delete process.env.AUTH_PROOF_MANIFEST_FILE;
			process.env[prebuiltProofBundleManifestEnvVar] = '/existing/prebuilt-manifest.json';
			const teardownPrebuilt = await runSetup();
			await teardownPrebuilt();
			expect(process.env[prebuiltProofBundleManifestEnvVar]).toBe(
				'/existing/prebuilt-manifest.json',
			);

			expect(prepareCalls).toBe(0);
			expect(await readdir(parentTempDir)).toEqual([]);
		});
	});

	it('cleans up the created temp directory if prepare throws during setup', async (): Promise<void> => {
		await withRestoredProofEnv(async (): Promise<void> => {
			const parentTempDir = await makeTempDirectory('proof-error-cleanup-parent-');
			const runSetup = createE2eHostProofBundlesGlobalSetup({
				repositoryRoot,
				parentTempDir,
				prepare: async (): Promise<string> => {
					throw new Error('simulated prebuild failure');
				},
			});

			await expect(runSetup()).rejects.toThrow('simulated prebuild failure');
			expect(process.env[prebuiltProofBundleManifestEnvVar]).toBeUndefined();
			expect(await readdir(parentTempDir)).toEqual([]);
		});
	});
});
