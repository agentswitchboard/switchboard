import { access, chmod, lstat, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	createE2eHostProofBundlesGlobalSetup,
	e2eHostPrebuiltProofBundlesProvideKey,
	type E2eHostProofBundlesProject,
} from '#sign-in-test-support/test-fixtures/e2e-host-proof-bundles-global-setup';
import {
	getRegisteredPrebuiltProofBundleManifest,
	loadProofBundles,
	preparePrebuiltProofBundles,
	prepareProofBundles,
	proofBundleManifestSchema,
	proofDigest,
	registerPrebuiltProofBundleManifest,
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

function createFakeProject(options: {
	readonly configWatch?: boolean;
	readonly globalWatch?: boolean;
}): {
	readonly project: E2eHostProofBundlesProject;
	readonly provided: (string | undefined)[];
} {
	const provided: (string | undefined)[] = [];
	const project: E2eHostProofBundlesProject = {
		config: options.configWatch === undefined ? {} : { watch: options.configWatch },
		globalConfig: options.globalWatch === undefined ? {} : { watch: options.globalWatch },
		provide(key, value): void {
			expect(key).toBe(e2eHostPrebuiltProofBundlesProvideKey);
			provided.push(value);
		},
	};
	return { project, provided };
}

afterEach(async (): Promise<void> => {
	registerPrebuiltProofBundleManifest(null);
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

async function withIsolatedProofState(work: () => Promise<void>): Promise<void> {
	const previousManifest = process.env.AUTH_PROOF_MANIFEST_FILE;
	const previousLegacyPrebuilt = process.env.AUTH_PROOF_PREBUILT_MANIFEST_FILE;
	delete process.env.AUTH_PROOF_MANIFEST_FILE;
	delete process.env.AUTH_PROOF_PREBUILT_MANIFEST_FILE;
	registerPrebuiltProofBundleManifest(null);
	try {
		await work();
	} finally {
		registerPrebuiltProofBundleManifest(null);
		if (previousManifest === undefined) delete process.env.AUTH_PROOF_MANIFEST_FILE;
		else process.env.AUTH_PROOF_MANIFEST_FILE = previousManifest;
		if (previousLegacyPrebuilt === undefined) delete process.env.AUTH_PROOF_PREBUILT_MANIFEST_FILE;
		else process.env.AUTH_PROOF_PREBUILT_MANIFEST_FILE = previousLegacyPrebuilt;
	}
}

describe('e2e-host-proof-bundles-global-setup (integration)', (): void => {
	it('does not register a prebuilt manifest inside the integration project even in mixed-project runs', (): void => {
		expect(getRegisteredPrebuiltProofBundleManifest()).toBeNull();
		expect(process.env.AUTH_PROOF_PREBUILT_MANIFEST_FILE).toBeUndefined();
	});

	it('prepares private 0o700/0o600 prebuilt bundles on one-shot runs via project.provide without touching process.env, fails closed on tamper, and cleans up on teardown', async (): Promise<void> => {
		await withIsolatedProofState(async (): Promise<void> => {
			const parentTempDir = await makeTempDirectory('proof-global-setup-parent-');
			const envBefore = { ...process.env };
			const { project, provided } = createFakeProject({
				configWatch: false,
				globalWatch: false,
			});
			const runSetup = createE2eHostProofBundlesGlobalSetup({ repositoryRoot, parentTempDir });
			const teardown = await runSetup(project);
			let tempDir: string | undefined;
			try {
				expect(provided).toHaveLength(1);
				const manifestPath = provided[0];
				expect(manifestPath).toBeTypeOf('string');
				if (manifestPath === undefined) throw new Error('Expected provided manifest path');
				tempDir = path.dirname(manifestPath);

				// globalSetup never mutates process.env.
				expect(process.env).toEqual(envBefore);

				const dirStats = await lstat(tempDir);
				expect(dirStats.isDirectory()).toBe(true);
				expect(dirStats.mode & 0o777).toBe(0o700);

				const manifestStats = await lstat(manifestPath);
				expect(manifestStats.isFile()).toBe(true);
				expect(manifestStats.mode & 0o777).toBe(0o600);

				const parsed = prebuiltManifestReadSchema.parse(
					JSON.parse(await readFile(manifestPath, 'utf8')),
				);

				registerPrebuiltProofBundleManifest(manifestPath);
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

			expect(provided).toEqual([provided[0], undefined]);
			expect(process.env).toEqual(envBefore);
			if (tempDir !== undefined) {
				await expect(access(tempDir)).rejects.toThrow(/ENOENT/u);
			}
		});
	});

	it.each([
		{ label: 'config.watch=true', configWatch: true, globalWatch: false },
		{ label: 'globalConfig.watch=true', configWatch: false, globalWatch: true },
		{ label: 'config.watch=undefined', configWatch: undefined, globalWatch: false },
		{ label: 'globalConfig.watch=undefined', configWatch: false, globalWatch: undefined },
	])(
		'skips prebuilding and provides undefined when watch is not strictly false ($label)',
		async ({ configWatch, globalWatch }): Promise<void> => {
			await withIsolatedProofState(async (): Promise<void> => {
				const parentTempDir = await makeTempDirectory('proof-watch-skip-parent-');
				let prepareCalls = 0;
				const runSetup = createE2eHostProofBundlesGlobalSetup({
					repositoryRoot,
					parentTempDir,
					prepare: async (): Promise<string> => {
						prepareCalls += 1;
						throw new Error('prepare must not run in watch mode');
					},
				});
				const { project, provided } = createFakeProject({
					...(configWatch === undefined ? {} : { configWatch }),
					...(globalWatch === undefined ? {} : { globalWatch }),
				});
				const teardown = await runSetup(project);
				await teardown();

				expect(prepareCalls).toBe(0);
				expect(provided).toEqual([undefined]);
				expect(await readdir(parentTempDir)).toEqual([]);
			});
		},
	);

	it('gives AUTH_PROOF_MANIFEST_FILE precedence over registered prebuilt manifest and causes setup to skip prebuilding', async (): Promise<void> => {
		await withIsolatedProofState(async (): Promise<void> => {
			const parentTempDir = await makeTempDirectory('proof-explicit-skip-parent-');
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

			registerPrebuiltProofBundleManifest(prebuiltManifestPath);
			process.env.AUTH_PROOF_MANIFEST_FILE = explicitManifestPath;

			const loaded = await loadProofBundles(repositoryRoot);
			expect(loaded.identity).toEqual(explicitManifest);
			expect(proofDigest(loaded.auth)).toBe(explicitManifest.auth.sha256);

			let prepareCalls = 0;
			const runSetup = createE2eHostProofBundlesGlobalSetup({
				repositoryRoot,
				parentTempDir,
				prepare: async (): Promise<string> => {
					prepareCalls += 1;
					throw new Error('prepare must not run when AUTH_PROOF_MANIFEST_FILE is set');
				},
			});
			const { project, provided } = createFakeProject({ configWatch: false, globalWatch: false });
			const teardown = await runSetup(project);
			await teardown();

			expect(prepareCalls).toBe(0);
			expect(provided).toEqual([undefined]);
			expect(await readdir(parentTempDir)).toEqual([]);
		});
	});

	it('ignores any inherited AUTH_PROOF_PREBUILT_MANIFEST_FILE env var in both loadProofBundles and setup', async (): Promise<void> => {
		await withIsolatedProofState(async (): Promise<void> => {
			const staleDir = await makeTempDirectory('proof-stale-env-dir-');
			const parentTempDir = await makeTempDirectory('proof-stale-env-setup-');
			await chmod(staleDir, 0o700);
			const staleManifestPath = await preparePrebuiltProofBundles(repositoryRoot, staleDir);
			// Tamper with the stale artifact so reading it via the env var would throw.
			await writeFile(path.join(staleDir, 'auth.mjs'), '// tampered stale env\n', { mode: 0o600 });

			process.env.AUTH_PROOF_PREBUILT_MANIFEST_FILE = staleManifestPath;

			// loadProofBundles ignores the env var and builds fresh modules cleanly.
			const loaded = await loadProofBundles(repositoryRoot);
			expect(loaded.identity).toBeNull();
			expect(loaded.auth.length).toBeGreaterThan(0);

			// setup also ignores the inherited env var and prepares a fresh per-run manifest.
			let preparedForDir: string | undefined;
			const runSetup = createE2eHostProofBundlesGlobalSetup({
				repositoryRoot,
				parentTempDir,
				prepare: async (_root, directory): Promise<string> => {
					preparedForDir = directory;
					return path.join(directory, 'prebuilt-manifest.json');
				},
			});
			const { project, provided } = createFakeProject({ configWatch: false, globalWatch: false });
			const teardown = await runSetup(project);
			try {
				expect(preparedForDir).toBeDefined();
				expect(provided).toEqual([path.join(preparedForDir ?? '', 'prebuilt-manifest.json')]);
			} finally {
				await teardown();
			}
		});
	});

	it('falls back to building fresh modules when the registered prebuilt manifest targets a different repositoryRoot', async (): Promise<void> => {
		await withIsolatedProofState(async (): Promise<void> => {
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

			registerPrebuiltProofBundleManifest(mismatchedPath);
			const loaded = await loadProofBundles(repositoryRoot);
			expect(loaded.identity).toBeNull();
			expect(proofDigest(loaded.auth)).toBe(manifest.auth.sha256);
		});
	});

	it('cleans up the created temp directory and does not provide a stale path if prepare throws', async (): Promise<void> => {
		await withIsolatedProofState(async (): Promise<void> => {
			const parentTempDir = await makeTempDirectory('proof-error-cleanup-parent-');
			const { project, provided } = createFakeProject({ configWatch: false, globalWatch: false });
			const runSetup = createE2eHostProofBundlesGlobalSetup({
				repositoryRoot,
				parentTempDir,
				prepare: async (): Promise<string> => {
					throw new Error('simulated prebuild failure');
				},
			});

			await expect(runSetup(project)).rejects.toThrow('simulated prebuild failure');
			expect(provided).toEqual([]);
			expect(await readdir(parentTempDir)).toEqual([]);
		});
	});
});
