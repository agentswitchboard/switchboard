import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { z } from 'zod';

const cacheFormatVersion = 1;
const rootConfigFiles = ['package.json', 'tsconfig.json'] as const;

export interface ProofBundleCacheRequest {
	readonly root: string;
	readonly entry: string;
	readonly kind: 'production' | 'proof';
	readonly buildSignature: string;
}

export interface CompiledProofBundle {
	readonly code: string;
	readonly inputPaths: readonly string[];
}

export type ProofBundleFileHashes = Map<string, Promise<string | null>>;

interface MemoryCacheEntry {
	readonly code: string;
	readonly inputPaths: readonly string[];
	readonly inputFingerprint: string;
}

const diskCacheEntrySchema = z.strictObject({
	formatVersion: z.literal(cacheFormatVersion),
	cacheKey: z.string().length(64),
	inputPaths: z.array(z.string().min(1)).min(1),
	inputFingerprint: z.string().length(64),
	outputSha256: z.string().length(64),
});

export interface ProofBundleCache {
	readonly getOrCompile: (
		request: ProofBundleCacheRequest,
		options?: { readonly fileHashes?: ProofBundleFileHashes | undefined },
	) => Promise<string>;
}

function sha256Hex(value: string | Uint8Array): string {
	return createHash('sha256').update(value).digest('hex');
}

function defaultCacheDirectory(): string {
	const userId = process.getuid?.() ?? 'user';
	return path.join(tmpdir(), `switchboard-proof-bundle-cache-${userId}`);
}

function requestCacheKey(request: ProofBundleCacheRequest, resolvedRoot: string): string {
	return sha256Hex(
		JSON.stringify({
			formatVersion: cacheFormatVersion,
			root: resolvedRoot,
			entry: request.entry,
			kind: request.kind,
			buildSignature: request.buildSignature,
		}),
	);
}

function isCacheableRelativeInput(inputPath: string): boolean {
	// Skip virtual esbuild namespaces (e.g. `namespace:path`) that cannot be verified on disk.
	return inputPath.length > 0 && !inputPath.includes(':');
}

async function hashFileCached(
	absolutePath: string,
	fileHashes: ProofBundleFileHashes,
): Promise<string | null> {
	const existing = fileHashes.get(absolutePath);
	if (existing !== undefined) return existing;
	const pending = readFile(absolutePath).then(
		(bytes) => sha256Hex(bytes),
		() => null,
	);
	fileHashes.set(absolutePath, pending);
	return pending;
}

async function fingerprintInputs(
	resolvedRoot: string,
	inputPaths: readonly string[],
	fileHashes: ProofBundleFileHashes,
): Promise<string | null> {
	if (inputPaths.length === 0) return null;
	for (const inputPath of inputPaths) {
		if (!isCacheableRelativeInput(inputPath)) return null;
	}
	const [inputDigests, configDigests] = await Promise.all([
		Promise.all(
			inputPaths.map(async (inputPath) => {
				const digest = await hashFileCached(path.resolve(resolvedRoot, inputPath), fileHashes);
				return [inputPath, digest] as const;
			}),
		),
		Promise.all(
			rootConfigFiles.map(async (configFile) => {
				const digest = await hashFileCached(path.resolve(resolvedRoot, configFile), fileHashes);
				return [configFile, digest ?? 'missing'] as const;
			}),
		),
	]);
	if (inputDigests.some(([, digest]) => digest === null)) return null;
	return sha256Hex(JSON.stringify({ inputs: inputDigests, configs: configDigests }));
}

async function ensurePrivateCacheDirectory(directory: string): Promise<boolean> {
	try {
		await mkdir(directory, { recursive: true, mode: 0o700 });
		const stats = await lstat(directory);
		if (!stats.isDirectory()) return false;
		if (process.getuid !== undefined && stats.uid !== process.getuid()) return false;
		if ((stats.mode & 0o022) !== 0) return false;
		return true;
	} catch {
		return false;
	}
}

async function writeAtomicPrivateFile(targetPath: string, content: string): Promise<void> {
	const tempPath = `${targetPath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
	try {
		await writeFile(tempPath, content, { mode: 0o600, flag: 'wx' });
		await rename(tempPath, targetPath);
	} catch (error) {
		await rm(tempPath, { force: true }).catch(() => undefined);
		throw error;
	}
}

async function readDiskCacheEntry(props: {
	readonly cacheDir: string;
	readonly cacheKey: string;
	readonly resolvedRoot: string;
	readonly fileHashes: ProofBundleFileHashes;
}): Promise<MemoryCacheEntry | null> {
	if (!(await ensurePrivateCacheDirectory(props.cacheDir))) return null;
	const metaPath = path.join(props.cacheDir, `${props.cacheKey}.meta.json`);
	try {
		const rawMeta: unknown = JSON.parse(await readFile(metaPath, 'utf8'));
		const parsed = diskCacheEntrySchema.safeParse(rawMeta);
		if (!parsed.success || parsed.data.cacheKey !== props.cacheKey) return null;
		const currentFingerprint = await fingerprintInputs(
			props.resolvedRoot,
			parsed.data.inputPaths,
			props.fileHashes,
		);
		if (currentFingerprint === null || currentFingerprint !== parsed.data.inputFingerprint)
			return null;
		const outputPath = path.join(props.cacheDir, `${parsed.data.outputSha256}.mjs`);
		const code = await readFile(outputPath, 'utf8');
		if (sha256Hex(code) !== parsed.data.outputSha256) return null;
		return {
			code,
			inputPaths: parsed.data.inputPaths,
			inputFingerprint: parsed.data.inputFingerprint,
		};
	} catch {
		return null;
	}
}

async function writeDiskCacheEntry(props: {
	readonly cacheDir: string;
	readonly cacheKey: string;
	readonly entry: MemoryCacheEntry;
}): Promise<void> {
	try {
		if (!(await ensurePrivateCacheDirectory(props.cacheDir))) return;
		const outputSha256 = sha256Hex(props.entry.code);
		const outputPath = path.join(props.cacheDir, `${outputSha256}.mjs`);
		await writeAtomicPrivateFile(outputPath, props.entry.code);
		const metaPath = path.join(props.cacheDir, `${props.cacheKey}.meta.json`);
		await writeAtomicPrivateFile(
			metaPath,
			JSON.stringify({
				formatVersion: cacheFormatVersion,
				cacheKey: props.cacheKey,
				inputPaths: [...props.entry.inputPaths],
				inputFingerprint: props.entry.inputFingerprint,
				outputSha256,
			}),
		);
	} catch {
		// Disk caching is best-effort; in-process cache and compiled output remain valid.
	}
}

export function createProofBundleCache(props: {
	readonly compile: (request: ProofBundleCacheRequest) => Promise<CompiledProofBundle>;
	readonly cacheDir?: string | null | undefined;
}): ProofBundleCache {
	const memory = new Map<string, MemoryCacheEntry>();
	const diskDir = props.cacheDir === undefined ? defaultCacheDirectory() : props.cacheDir;

	return {
		async getOrCompile(request, options): Promise<string> {
			const resolvedRoot = path.resolve(request.root);
			const cacheKey = requestCacheKey(request, resolvedRoot);
			const fileHashes = options?.fileHashes ?? new Map<string, Promise<string | null>>();

			const inMemory = memory.get(cacheKey);
			if (inMemory !== undefined) {
				const currentFingerprint = await fingerprintInputs(
					resolvedRoot,
					inMemory.inputPaths,
					fileHashes,
				);
				if (currentFingerprint !== null && currentFingerprint === inMemory.inputFingerprint)
					return inMemory.code;
				memory.delete(cacheKey);
			}

			if (diskDir !== null) {
				const fromDisk = await readDiskCacheEntry({
					cacheDir: diskDir,
					cacheKey,
					resolvedRoot,
					fileHashes,
				});
				if (fromDisk !== null) {
					memory.set(cacheKey, fromDisk);
					return fromDisk.code;
				}
			}

			const compiled = await props.compile(request);
			const sortedInputs = [...new Set(compiled.inputPaths)].toSorted((left, right) =>
				left.localeCompare(right),
			);
			const inputFingerprint = await fingerprintInputs(resolvedRoot, sortedInputs, fileHashes);
			if (inputFingerprint !== null) {
				const entry: MemoryCacheEntry = {
					code: compiled.code,
					inputPaths: sortedInputs,
					inputFingerprint,
				};
				memory.set(cacheKey, entry);
				if (diskDir !== null) await writeDiskCacheEntry({ cacheDir: diskDir, cacheKey, entry });
			}
			return compiled.code;
		},
	};
}
