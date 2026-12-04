import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
	loadProofBundles,
	prepareProofBundles,
	proofDigest,
	recordProofHarness,
} from '#sign-in-test-support/test-fixtures/proof-bundle-artifacts';
import {
	createProofBundleCache,
	type CompiledProofBundle,
	type ProofBundleCacheRequest,
} from '#sign-in-test-support/test-fixtures/proof-bundle-cache';

const temporaryDirectories: string[] = [];

async function makeTempDirectory(prefix: string): Promise<string> {
	const directory = await mkdtemp(path.join(tmpdir(), prefix));
	temporaryDirectories.push(directory);
	return directory;
}

afterEach(async (): Promise<void> => {
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

describe('proof-bundle-cache', (): void => {
	it('reuses cached bundles in-process and across instances until an input fingerprint changes', async (): Promise<void> => {
		const workspaceRoot = await makeTempDirectory('proof-bundle-cache-root-');
		const cacheDir = await makeTempDirectory('proof-bundle-cache-store-');
		const entryRelative = 'entry.ts';
		const depRelative = 'dep.ts';
		const entryPath = path.join(workspaceRoot, entryRelative);
		const depPath = path.join(workspaceRoot, depRelative);
		await writeFile(depPath, 'export const version = "aaa";\n', 'utf8');
		await writeFile(
			entryPath,
			'import { version } from "./dep";\nexport default version;\n',
			'utf8',
		);

		let firstCompiles = 0;
		const compile = async (request: ProofBundleCacheRequest): Promise<CompiledProofBundle> => {
			firstCompiles += 1;
			const [entrySource, depSource] = await Promise.all([
				readFile(path.join(request.root, entryRelative), 'utf8'),
				readFile(path.join(request.root, depRelative), 'utf8'),
			]);
			return {
				code: `// ${request.kind}:${request.buildSignature}\n${depSource}${entrySource}`,
				inputPaths: [entryRelative, depRelative],
			};
		};

		const firstCache = createProofBundleCache({ compile, cacheDir });
		const request: ProofBundleCacheRequest = {
			root: workspaceRoot,
			entry: entryRelative,
			kind: 'proof',
			buildSignature: 'sig-1',
		};

		const firstOutput = await firstCache.getOrCompile(request);
		expect(firstCompiles).toBe(1);
		expect(firstOutput).toContain('"aaa"');

		// Repeated call with identical inputs hits in-process cache.
		expect(await firstCache.getOrCompile(request)).toBe(firstOutput);
		expect(firstCompiles).toBe(1);

		// Separate cache instance (simulating another Vitest worker) hits the fingerprinted disk cache.
		let secondCompiles = 0;
		const secondCache = createProofBundleCache({
			cacheDir,
			compile: async (req) => {
				secondCompiles += 1;
				return compile(req);
			},
		});
		expect(await secondCache.getOrCompile(request)).toBe(firstOutput);
		expect(secondCompiles).toBe(0);

		// Different build kind or buildSignature never collides with the cached entry.
		const productionOutput = await firstCache.getOrCompile({ ...request, kind: 'production' });
		expect(productionOutput).not.toBe(firstOutput);
		expect(firstCompiles).toBe(2);

		// Same-length, immediate edit to a transitive dependency invalidates both memory and disk caches.
		await writeFile(depPath, 'export const version = "bbb";\n', 'utf8');
		const rebuiltOutput = await firstCache.getOrCompile(request);
		expect(firstCompiles).toBe(3);
		expect(rebuiltOutput).toContain('"bbb"');
		expect(rebuiltOutput).not.toBe(firstOutput);

		// The second instance also sees the invalidated fingerprint and reads the updated disk entry.
		expect(await secondCache.getOrCompile(request)).toBe(rebuiltOutput);
		expect(secondCompiles).toBe(0);

		// Deleting a tracked input invalidates the entry cleanly.
		await rm(depPath);
		await expect(firstCache.getOrCompile(request)).rejects.toThrow(/ENOENT/u);
	});

	it('rebuilds when a cached disk artifact file is tampered with', async (): Promise<void> => {
		const workspaceRoot = await makeTempDirectory('proof-bundle-tamper-root-');
		const cacheDir = await makeTempDirectory('proof-bundle-tamper-store-');
		const entryRelative = 'entry.ts';
		await writeFile(path.join(workspaceRoot, entryRelative), 'export const ok = true;\n', 'utf8');

		const request: ProofBundleCacheRequest = {
			root: workspaceRoot,
			entry: entryRelative,
			kind: 'production',
			buildSignature: 'sig-tamper',
		};
		const compile = async (): Promise<CompiledProofBundle> => ({
			code: await readFile(path.join(workspaceRoot, entryRelative), 'utf8'),
			inputPaths: [entryRelative],
		});

		const writer = createProofBundleCache({ compile, cacheDir });
		const original = await writer.getOrCompile(request);
		const artifactPath = path.join(cacheDir, `${proofDigest(original)}.mjs`);
		await writeFile(artifactPath, 'export const ok = false;\n', 'utf8');

		let readerCompiles = 0;
		const reader = createProofBundleCache({
			cacheDir,
			compile: async () => {
				readerCompiles += 1;
				return compile();
			},
		});
		expect(await reader.getOrCompile(request)).toBe(original);
		expect(readerCompiles).toBe(1);
	});

	it('keeps per-scenario artifact directories, receipt files, and manifest validation separate', async (): Promise<void> => {
		const repositoryRoot = fileURLToPath(new URL('../../../../', import.meta.url));
		const evidenceA = await makeTempDirectory('proof-bundle-evidence-a-');
		const evidenceB = await makeTempDirectory('proof-bundle-evidence-b-');
		const manifestA = await prepareProofBundles(repositoryRoot, evidenceA);
		const manifestB = await prepareProofBundles(repositoryRoot, evidenceB);

		expect(manifestA.auth.file).toBe(path.join(evidenceA, 'auth.mjs'));
		expect(manifestB.auth.file).toBe(path.join(evidenceB, 'auth.mjs'));
		expect(manifestA.auth.sha256).toBe(manifestB.auth.sha256);
		expect(manifestA.productionAuth.sha256).toBe(manifestB.productionAuth.sha256);
		expect(manifestA.configurationSource).toBe(manifestB.configurationSource);

		const manifestFileA = path.join(evidenceA, 'manifest.json');
		const manifestFileB = path.join(evidenceB, 'manifest.json');
		await writeFile(manifestFileA, JSON.stringify(manifestA), { mode: 0o600 });
		await writeFile(manifestFileB, JSON.stringify(manifestB), { mode: 0o600 });

		const previousManifestEnv = process.env.AUTH_PROOF_MANIFEST_FILE;
		try {
			process.env.AUTH_PROOF_MANIFEST_FILE = manifestFileA;
			await recordProofHarness({
				receiptId: 'scenario-a',
				identity: manifestA,
				configuration: { host: 'cloudflare' },
				client: { name: 'a' },
				requestLimits: {
					outerCounter: 'cloudflare-real-binding',
					backingFailure: 'none',
					observations: [],
				},
				ready: true,
				readinessEvent: 'jwks',
			});

			process.env.AUTH_PROOF_MANIFEST_FILE = manifestFileB;
			await recordProofHarness({
				receiptId: 'scenario-b',
				identity: manifestB,
				configuration: { host: 'node' },
				client: { name: 'b' },
				requestLimits: {
					outerCounter: 'node-fixed-window',
					backingFailure: 'none',
					observations: [],
				},
				ready: true,
				readinessEvent: 'personToken',
			});

			const receiptA: unknown = JSON.parse(
				await readFile(path.join(evidenceA, 'harness-scenario-a.json'), 'utf8'),
			);
			const receiptB: unknown = JSON.parse(
				await readFile(path.join(evidenceB, 'harness-scenario-b.json'), 'utf8'),
			);
			expect(receiptA).toMatchObject({ receiptId: 'scenario-a', readinessEvent: 'jwks' });
			expect(receiptB).toMatchObject({ receiptId: 'scenario-b', readinessEvent: 'personToken' });

			// Tampering with scenario B's declared module file is still caught by loadProofBundles.
			await writeFile(manifestB.auth.file, '// tampered\n', { mode: 0o600 });
			await expect(loadProofBundles(repositoryRoot)).rejects.toThrow(
				'Executed proof module differs from its declared artifact',
			);
		} finally {
			if (previousManifestEnv === undefined) delete process.env.AUTH_PROOF_MANIFEST_FILE;
			else process.env.AUTH_PROOF_MANIFEST_FILE = previousManifestEnv;
		}
	});
});
