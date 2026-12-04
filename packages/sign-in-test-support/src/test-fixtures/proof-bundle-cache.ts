import { createHash } from 'node:crypto';
import { access, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

const cacheFormatVersion = 2;
const ancestorConfigNames = [
	'package.json',
	'tsconfig.json',
	'tsconfig.base.json',
	'tsconfig.build.json',
] as const;
const workspaceRootConfigNames = [...ancestorConfigNames, 'pnpm-lock.yaml'] as const;

export interface ProofBundleCacheRequest {
	readonly root: string;
	readonly entry: string;
	readonly kind: 'production' | 'proof';
	readonly buildSignature: string;
}

export interface CompiledProofBundle {
	readonly code: string;
	readonly inputPaths: readonly string[];
	/**
	 * Optional SHA-256 digests of the exact file contents the compiler read during compilation,
	 * keyed by absolute path or path relative to `request.root`. If any digest differs from a fresh
	 * post-compile disk read, publication is skipped so a torn/stale build is never cached.
	 */
	readonly observedInputDigests?: Readonly<Record<string, string>> | undefined;
}

/** Per-lookup hash memo shared across read-only cache hits; never reused during cache publication. */
export type ProofBundleFileHashes = Map<string, Promise<string | null>>;

interface MemoryCacheEntry {
	readonly code: string;
	readonly inputPaths: readonly string[];
	readonly configPaths: readonly string[];
	readonly inputFingerprint: string;
}

export interface ProofBundleCache {
	readonly getOrCompile: (
		request: ProofBundleCacheRequest,
		options?: { readonly fileHashes?: ProofBundleFileHashes | undefined },
	) => Promise<string>;
}

function sha256Hex(value: string | Uint8Array): string {
	return createHash('sha256').update(value).digest('hex');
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

function isCacheableInputPath(inputPath: string): boolean {
	// Skip virtual esbuild namespaces (e.g. `namespace:path`) that cannot be verified on disk.
	return inputPath.length > 0 && !inputPath.includes(':');
}

function isWithinDirectory(rootDirectory: string, candidatePath: string): boolean {
	const relative = path.relative(rootDirectory, candidatePath);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function fileExists(filePath: string): Promise<boolean> {
	try {
		await access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function walkConfigChain(props: {
	readonly currentDirectory: string;
	readonly resolvedRoot: string;
	readonly insideRoot: boolean;
	readonly visitedInsideRoot: Set<string>;
	readonly visitedOutsideRoot: Set<string>;
	readonly configPaths: Set<string>;
}): Promise<void> {
	const visited = props.insideRoot ? props.visitedInsideRoot : props.visitedOutsideRoot;
	if (visited.has(props.currentDirectory)) return;
	visited.add(props.currentDirectory);
	for (const configName of ancestorConfigNames)
		props.configPaths.add(path.join(props.currentDirectory, configName));
	if (props.currentDirectory === props.resolvedRoot) return;
	if (!props.insideRoot && (await fileExists(path.join(props.currentDirectory, 'package.json'))))
		return;
	const parent = path.dirname(props.currentDirectory);
	if (parent === props.currentDirectory) return;
	await walkConfigChain({ ...props, currentDirectory: parent });
}

async function collectResolutionConfigPaths(
	resolvedRoot: string,
	absoluteFilePaths: readonly string[],
): Promise<readonly string[]> {
	const configPaths = new Set<string>(
		workspaceRootConfigNames.map((configName) => path.join(resolvedRoot, configName)),
	);
	const visitedInsideRoot = new Set<string>();
	const visitedOutsideRoot = new Set<string>();

	const startDirectories = await Promise.all(
		absoluteFilePaths.map(async (filePath): Promise<readonly string[]> => {
			const logicalDirectory = path.dirname(filePath);
			const resolvedRealPath = await realpath(filePath).catch(() => null);
			if (resolvedRealPath === null) return [logicalDirectory];
			const realDirectory = path.dirname(resolvedRealPath);
			return realDirectory === logicalDirectory
				? [logicalDirectory]
				: [logicalDirectory, realDirectory];
		}),
	);

	const uniqueStartDirectories = [...new Set(startDirectories.flat())];
	await Promise.all(
		uniqueStartDirectories.map((startDirectory) =>
			walkConfigChain({
				currentDirectory: startDirectory,
				resolvedRoot,
				insideRoot: isWithinDirectory(resolvedRoot, startDirectory),
				visitedInsideRoot,
				visitedOutsideRoot,
				configPaths,
			}),
		),
	);

	return [...configPaths].toSorted((left, right) => left.localeCompare(right));
}

async function hashFile(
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

async function computeFingerprint(props: {
	readonly inputPaths: readonly string[];
	readonly configPaths: readonly string[];
	readonly fileHashes: ProofBundleFileHashes;
}): Promise<string | null> {
	if (props.inputPaths.length === 0) return null;
	const [inputDigests, configDigests] = await Promise.all([
		Promise.all(
			props.inputPaths.map(async (inputPath) => {
				const digest = await hashFile(inputPath, props.fileHashes);
				return [inputPath, digest] as const;
			}),
		),
		Promise.all(
			props.configPaths.map(async (configPath) => {
				const digest = await hashFile(configPath, props.fileHashes);
				return [configPath, digest ?? 'missing'] as const;
			}),
		),
	]);
	if (inputDigests.some(([, digest]) => digest === null)) return null;
	return sha256Hex(JSON.stringify({ inputs: inputDigests, configs: configDigests }));
}

async function snapshotDigests(
	absolutePaths: readonly string[],
): Promise<ReadonlyMap<string, string | null>> {
	const freshHashes: ProofBundleFileHashes = new Map();
	const entries = await Promise.all(
		absolutePaths.map(async (filePath) => {
			const digest = await hashFile(filePath, freshHashes);
			return [filePath, digest] as const;
		}),
	);
	return new Map(entries);
}

async function isPublicationSnapshotStable(props: {
	readonly resolvedRoot: string;
	readonly preCompileSnapshot: ReadonlyMap<string, string | null>;
	readonly observedInputDigests: Readonly<Record<string, string>> | undefined;
	readonly postFileHashes: ProofBundleFileHashes;
}): Promise<boolean> {
	// 1. Every file snapshotted before compile must retain its exact SHA-256 after compile.
	const preChecks = await Promise.all(
		[...props.preCompileSnapshot.entries()].map(async ([filePath, preDigest]) => {
			const postDigest = await hashFile(filePath, props.postFileHashes);
			return postDigest === preDigest;
		}),
	);
	if (preChecks.some((unchanged) => !unchanged)) return false;

	// 2. Every file digest observed by the compiler must match the fresh post-compile disk bytes.
	if (props.observedInputDigests !== undefined) {
		const observedChecks = await Promise.all(
			Object.entries(props.observedInputDigests).map(async ([rawPath, observedDigest]) => {
				const absolutePath = path.resolve(props.resolvedRoot, rawPath);
				const postDigest = await hashFile(absolutePath, props.postFileHashes);
				return postDigest !== null && postDigest === observedDigest;
			}),
		);
		if (observedChecks.some((unchanged) => !unchanged)) return false;
	}

	return true;
}

/** Strictly in-process memory cache keyed by build signature and complete input + resolver config hashes. */
export function createProofBundleCache(props: {
	readonly compile: (request: ProofBundleCacheRequest) => Promise<CompiledProofBundle>;
}): ProofBundleCache {
	const memory = new Map<string, MemoryCacheEntry>();

	return {
		async getOrCompile(request, options): Promise<string> {
			const resolvedRoot = path.resolve(request.root);
			const cacheKey = requestCacheKey(request, resolvedRoot);
			const lookupFileHashes = options?.fileHashes ?? new Map<string, Promise<string | null>>();

			const existing = memory.get(cacheKey);
			let priorTrackedPaths: readonly string[] = [];
			if (existing !== undefined) {
				const currentFingerprint = await computeFingerprint({
					inputPaths: existing.inputPaths,
					configPaths: existing.configPaths,
					fileHashes: lookupFileHashes,
				});
				if (currentFingerprint !== null && currentFingerprint === existing.inputFingerprint)
					return existing.code;
				priorTrackedPaths = [...existing.inputPaths, ...existing.configPaths];
				memory.delete(cacheKey);
			}

			// Pre-compile snapshot uses fresh disk reads (never shared lookupFileHashes).
			const entryAbsolutePath = path.resolve(resolvedRoot, request.entry);
			const preConfigPaths = await collectResolutionConfigPaths(resolvedRoot, [entryAbsolutePath]);
			const preCompilePaths = [
				...new Set([entryAbsolutePath, ...preConfigPaths, ...priorTrackedPaths]),
			];
			const preCompileSnapshot = await snapshotDigests(preCompilePaths);

			const compiled = await props.compile(request);
			if (compiled.inputPaths.some((inputPath) => !isCacheableInputPath(inputPath)))
				return compiled.code;

			const resolvedInputPaths = [
				...new Set([
					entryAbsolutePath,
					...compiled.inputPaths.map((inputPath) => path.resolve(resolvedRoot, inputPath)),
				]),
			].toSorted((left, right) => left.localeCompare(right));
			const postConfigPaths = await collectResolutionConfigPaths(resolvedRoot, resolvedInputPaths);

			// Post-compile publication verification uses a dedicated fresh hash map.
			const postFileHashes: ProofBundleFileHashes = new Map();
			const postFingerprint = await computeFingerprint({
				inputPaths: resolvedInputPaths,
				configPaths: postConfigPaths,
				fileHashes: postFileHashes,
			});
			if (postFingerprint === null) return compiled.code;

			const stable = await isPublicationSnapshotStable({
				resolvedRoot,
				preCompileSnapshot,
				observedInputDigests: compiled.observedInputDigests,
				postFileHashes,
			});
			if (stable) {
				memory.set(cacheKey, {
					code: compiled.code,
					inputPaths: resolvedInputPaths,
					configPaths: postConfigPaths,
					inputFingerprint: postFingerprint,
				});
			}
			return compiled.code;
		},
	};
}
