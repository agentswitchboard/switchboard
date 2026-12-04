import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
	bundleProofApplication,
	loadProofBundles,
	prepareProofBundles,
	recordProofHarness,
} from '#sign-in-test-support/test-fixtures/proof-bundle-artifacts';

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

describe('proof-bundle-cache (integration)', (): void => {
	it('invalidates the real esbuild bundle cache when a nested dependency package.json exports map changes', async (): Promise<void> => {
		const workspaceRoot = await makeTempDirectory('proof-bundle-exports-regression-');
		const depDirectory = path.join(workspaceRoot, 'node_modules/nested-dep');
		await mkdir(path.join(workspaceRoot, 'src'), { recursive: true });
		await mkdir(depDirectory, { recursive: true });

		await writeFile(
			path.join(workspaceRoot, 'package.json'),
			JSON.stringify({ name: 'exports-regression-root', type: 'module' }),
			'utf8',
		);
		await writeFile(
			path.join(depDirectory, 'package.json'),
			JSON.stringify({
				name: 'nested-dep',
				type: 'module',
				exports: { '.': './first.mjs' },
			}),
			'utf8',
		);
		await writeFile(
			path.join(depDirectory, 'first.mjs'),
			'export const marker = "first-export-value";\n',
			'utf8',
		);
		await writeFile(
			path.join(depDirectory, 'second.mjs'),
			'export const marker = "second-export-value";\n',
			'utf8',
		);
		await writeFile(
			path.join(workspaceRoot, 'src/entry.ts'),
			'import { marker } from "nested-dep";\nexport const output = marker;\n',
			'utf8',
		);

		const firstBundle = await bundleProofApplication(workspaceRoot, 'src/entry.ts');
		expect(firstBundle).toContain('first-export-value');
		expect(firstBundle).not.toContain('second-export-value');

		// Repeated call with unchanged inputs reuses the exact cached bundle bytes.
		expect(await bundleProofApplication(workspaceRoot, 'src/entry.ts')).toBe(firstBundle);

		// Mutate ONLY the nested dependency's package.json exports map; first.mjs stays byte-identical on disk.
		await writeFile(
			path.join(depDirectory, 'package.json'),
			JSON.stringify({
				name: 'nested-dep',
				type: 'module',
				exports: { '.': './second.mjs' },
			}),
			'utf8',
		);

		const secondBundle = await bundleProofApplication(workspaceRoot, 'src/entry.ts');
		expect(secondBundle).toContain('second-export-value');
		expect(secondBundle).not.toContain('first-export-value');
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
