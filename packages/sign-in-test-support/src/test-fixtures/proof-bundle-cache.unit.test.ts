import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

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

function sha256(content: string): string {
	return createHash('sha256').update(content).digest('hex');
}

afterEach(async (): Promise<void> => {
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

describe('proof-bundle-cache (unit)', (): void => {
	it('reuses in-memory entries and invalidates on same-length input, resolver config, signature, or missing-file changes', async (): Promise<void> => {
		const workspaceRoot = await makeTempDirectory('proof-bundle-unit-root-');
		const depDirectory = path.join(workspaceRoot, 'node_modules/nested-dep');
		await mkdir(depDirectory, { recursive: true });
		const entryRelative = 'src/entry.ts';
		const depRelative = 'node_modules/nested-dep/first.mjs';
		const depPackagePath = path.join(depDirectory, 'package.json');
		const entryPath = path.join(workspaceRoot, entryRelative);
		const depPath = path.join(workspaceRoot, depRelative);

		await mkdir(path.dirname(entryPath), { recursive: true });
		await writeFile(
			depPackagePath,
			'{"name":"nested-dep","exports":{".":"./first.mjs"}}\n',
			'utf8',
		);
		await writeFile(depPath, 'export const version = "aaa";\n', 'utf8');
		await writeFile(
			entryPath,
			'import { version } from "nested-dep";\nexport default version;\n',
			'utf8',
		);

		let compiles = 0;
		const cache = createProofBundleCache({
			compile: async (request): Promise<CompiledProofBundle> => {
				compiles += 1;
				const [entrySource, depSource, depManifest] = await Promise.all([
					readFile(path.join(request.root, entryRelative), 'utf8'),
					readFile(path.join(request.root, depRelative), 'utf8'),
					readFile(depPackagePath, 'utf8'),
				]);
				return {
					code: `// ${request.kind}:${request.buildSignature}\n// ${depManifest.trim()}\n${depSource}${entrySource}`,
					inputPaths: [entryRelative, depRelative],
				};
			},
		});

		const request: ProofBundleCacheRequest = {
			root: workspaceRoot,
			entry: entryRelative,
			kind: 'proof',
			buildSignature: 'sig-1',
		};

		const firstOutput = await cache.getOrCompile(request);
		expect(compiles).toBe(1);
		expect(firstOutput).toContain('"aaa"');

		// Identical inputs hit the in-memory cache without recompiling.
		expect(await cache.getOrCompile(request)).toBe(firstOutput);
		expect(compiles).toBe(1);

		// Different build kind or buildSignature never collides with the cached entry.
		const productionOutput = await cache.getOrCompile({ ...request, kind: 'production' });
		expect(productionOutput).not.toBe(firstOutput);
		expect(compiles).toBe(2);

		const newSignatureOutput = await cache.getOrCompile({ ...request, buildSignature: 'sig-2' });
		expect(newSignatureOutput).not.toBe(firstOutput);
		expect(compiles).toBe(3);

		// Same-length, immediate edit to a transitive dependency invalidates the entry.
		await writeFile(depPath, 'export const version = "bbb";\n', 'utf8');
		const editedDepOutput = await cache.getOrCompile(request);
		expect(compiles).toBe(4);
		expect(editedDepOutput).toContain('"bbb"');
		expect(await cache.getOrCompile(request)).toBe(editedDepOutput);
		expect(compiles).toBe(4);

		// Mutating only the nested dependency's package.json (leaving first.mjs untouched) invalidates.
		await writeFile(
			depPackagePath,
			'{"name":"nested-dep","exports":{".":"./other.mjs"}}\n',
			'utf8',
		);
		const editedManifestOutput = await cache.getOrCompile(request);
		expect(compiles).toBe(5);
		expect(editedManifestOutput).toContain('./other.mjs');

		// Deleting a tracked input invalidates the entry and surfaces the missing-file error.
		await rm(depPath);
		await expect(cache.getOrCompile(request)).rejects.toThrow(/ENOENT/u);
	});

	it('declines to cache a build when the entry input mutates mid-compile', async (): Promise<void> => {
		const workspaceRoot = await makeTempDirectory('proof-bundle-barrier-entry-');
		const entryRelative = 'entry.ts';
		const entryPath = path.join(workspaceRoot, entryRelative);
		await writeFile(entryPath, 'export const version = "v1";\n', 'utf8');

		let compiles = 0;
		const compileEntered = Promise.withResolvers<void>();
		const releaseFirstCompile = Promise.withResolvers<void>();

		const cache = createProofBundleCache({
			compile: async (request): Promise<CompiledProofBundle> => {
				compiles += 1;
				const currentCall = compiles;
				const source = await readFile(path.join(request.root, entryRelative), 'utf8');
				if (currentCall === 1) {
					compileEntered.resolve();
					await releaseFirstCompile.promise;
				}
				return { code: source, inputPaths: [entryRelative] };
			},
		});

		const request: ProofBundleCacheRequest = {
			root: workspaceRoot,
			entry: entryRelative,
			kind: 'proof',
			buildSignature: 'sig-barrier',
		};

		const firstPending = cache.getOrCompile(request);
		await compileEntered.promise;
		// Mutate the entry file with identical byte length while compile #1 is suspended.
		await writeFile(entryPath, 'export const version = "v2";\n', 'utf8');
		releaseFirstCompile.resolve();

		expect(await firstPending).toContain('"v1"');
		expect(compiles).toBe(1);

		// Because entry.ts mutated mid-compile, the stale v1 output must NOT have been cached.
		const secondOutput = await cache.getOrCompile(request);
		expect(compiles).toBe(2);
		expect(secondOutput).toContain('"v2"');

		// Now that inputs are stable, the v2 build is cached and reused.
		expect(await cache.getOrCompile(request)).toBe(secondOutput);
		expect(compiles).toBe(2);
	});

	it('declines to cache a cold build when a newly discovered transitive dependency mutates mid-compile', async (): Promise<void> => {
		const workspaceRoot = await makeTempDirectory('proof-bundle-barrier-dep-');
		const entryRelative = 'entry.ts';
		const depRelative = 'dep.ts';
		const entryPath = path.join(workspaceRoot, entryRelative);
		const depPath = path.join(workspaceRoot, depRelative);
		await writeFile(entryPath, 'export * from "./dep";\n', 'utf8');
		await writeFile(depPath, 'export const value = "v1";\n', 'utf8');

		let compiles = 0;
		const compileEntered = Promise.withResolvers<void>();
		const releaseFirstCompile = Promise.withResolvers<void>();

		const cache = createProofBundleCache({
			compile: async (request): Promise<CompiledProofBundle> => {
				compiles += 1;
				const currentCall = compiles;
				const [entrySource, depSource] = await Promise.all([
					readFile(path.join(request.root, entryRelative), 'utf8'),
					readFile(path.join(request.root, depRelative), 'utf8'),
				]);
				if (currentCall === 1) {
					compileEntered.resolve();
					await releaseFirstCompile.promise;
				}
				return {
					code: `${depSource}${entrySource}`,
					inputPaths: [entryRelative, depRelative],
					observedInputDigests: {
						[entryRelative]: sha256(entrySource),
						[depRelative]: sha256(depSource),
					},
				};
			},
		});

		const request: ProofBundleCacheRequest = {
			root: workspaceRoot,
			entry: entryRelative,
			kind: 'proof',
			buildSignature: 'sig-barrier-dep',
		};

		const firstPending = cache.getOrCompile(request);
		await compileEntered.promise;
		// Mutate only the newly discovered transitive dependency while compile #1 is suspended.
		await writeFile(depPath, 'export const value = "v2";\n', 'utf8');
		releaseFirstCompile.resolve();

		expect(await firstPending).toContain('"v1"');
		expect(compiles).toBe(1);

		const secondOutput = await cache.getOrCompile(request);
		expect(compiles).toBe(2);
		expect(secondOutput).toContain('"v2"');

		expect(await cache.getOrCompile(request)).toBe(secondOutput);
		expect(compiles).toBe(2);
	});
});
