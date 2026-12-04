import { createHash } from 'node:crypto';
import { access, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

import { parse, type ParseError, type ParseOptions } from 'jsonc-parser';

const cacheFormatVersion = 3;
const parseJsonc: (text: string, errors: ParseError[], options: ParseOptions) => unknown = parse;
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

/** Per-lookup memo shared across read-only cache hits; never reused during cache publication. */
export interface ProofBundleLookupMemo {
	readonly fileHashes: Map<string, Promise<string | null>>;
	readonly directoryDigests: Map<string, Promise<string>>;
}

export function createProofBundleLookupMemo(): ProofBundleLookupMemo {
	return {
		fileHashes: new Map(),
		directoryDigests: new Map(),
	};
}

interface MemoryCacheEntry {
	readonly code: string;
	readonly inputPaths: readonly string[];
	readonly configPaths: readonly string[];
	readonly trackedDirectories: readonly string[];
	readonly inputFingerprint: string;
}

export interface ProofBundleCache {
	readonly getOrCompile: (
		request: ProofBundleCacheRequest,
		options?: { readonly lookupMemo?: ProofBundleLookupMemo | undefined },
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

async function walkResolutionChain(props: {
	readonly currentDirectory: string;
	readonly resolvedRoot: string;
	readonly insideRoot: boolean;
	readonly visitedInsideRoot: Set<string>;
	readonly visitedOutsideRoot: Set<string>;
	readonly configPaths: Set<string>;
	readonly trackedDirectories: Set<string>;
}): Promise<void> {
	const visited = props.insideRoot ? props.visitedInsideRoot : props.visitedOutsideRoot;
	if (visited.has(props.currentDirectory)) return;
	visited.add(props.currentDirectory);
	props.trackedDirectories.add(props.currentDirectory);
	const nodeModulesDir = path.join(props.currentDirectory, 'node_modules');
	props.trackedDirectories.add(nodeModulesDir);
	const nodeModulesEntries = await readdir(nodeModulesDir).catch(() => null);
	if (nodeModulesEntries !== null) {
		for (const entry of nodeModulesEntries) {
			if (entry.startsWith('@')) props.trackedDirectories.add(path.join(nodeModulesDir, entry));
		}
	}
	for (const configName of ancestorConfigNames)
		props.configPaths.add(path.join(props.currentDirectory, configName));
	if (props.currentDirectory === props.resolvedRoot) return;
	if (!props.insideRoot && (await fileExists(path.join(props.currentDirectory, 'package.json'))))
		return;
	const parent = path.dirname(props.currentDirectory);
	if (parent === props.currentDirectory) return;
	await walkResolutionChain({ ...props, currentDirectory: parent });
}

function parseTsconfigExtends(text: string): readonly string[] {
	const errors: ParseError[] = [];
	const parsed = parseJsonc(text, errors, { allowTrailingComma: true, disallowComments: false });
	if (typeof parsed !== 'object' || parsed === null || !('extends' in parsed)) return [];
	const rawExtends = parsed.extends;
	if (typeof rawExtends === 'string' && rawExtends.length > 0) return [rawExtends];
	if (Array.isArray(rawExtends)) {
		return rawExtends.filter((item): item is string => typeof item === 'string' && item.length > 0);
	}
	return [];
}

function tsconfigSpecifierCandidates(baseDirectory: string, specifier: string): readonly string[] {
	if (specifier.endsWith('.json')) return [path.resolve(baseDirectory, specifier)];
	return [
		path.resolve(baseDirectory, `${specifier}.json`),
		path.resolve(baseDirectory, specifier, 'tsconfig.json'),
		path.resolve(baseDirectory, specifier),
	];
}

function resolveTsconfigExtendsCandidates(
	fromTsconfigPath: string,
	resolvedRoot: string,
	specifier: string,
): readonly string[] {
	const baseDirectory = path.dirname(fromTsconfigPath);
	if (specifier.startsWith('./') || specifier.startsWith('../') || path.isAbsolute(specifier))
		return tsconfigSpecifierCandidates(baseDirectory, specifier);
	const candidates: string[] = [];
	let current = baseDirectory;
	for (;;) {
		candidates.push(...tsconfigSpecifierCandidates(path.join(current, 'node_modules'), specifier));
		if (current === resolvedRoot) break;
		const parent = path.dirname(current);
		if (parent === current) break;
		current = parent;
	}
	return candidates;
}

async function expandExtendedTsconfigs(props: {
	readonly resolvedRoot: string;
	readonly configPaths: Set<string>;
	readonly visitedTsconfigs: Set<string>;
	readonly pendingTsconfigs: readonly string[];
}): Promise<void> {
	const nextPending: string[] = [];
	await Promise.all(
		props.pendingTsconfigs.map(async (tsconfigPath): Promise<void> => {
			if (props.visitedTsconfigs.has(tsconfigPath)) return;
			props.visitedTsconfigs.add(tsconfigPath);
			const text = await readFile(tsconfigPath, 'utf8').catch(() => null);
			if (text === null) return;
			for (const specifier of parseTsconfigExtends(text)) {
				const candidates = resolveTsconfigExtendsCandidates(
					tsconfigPath,
					props.resolvedRoot,
					specifier,
				);
				for (const candidate of candidates) {
					props.configPaths.add(candidate);
					if (!props.visitedTsconfigs.has(candidate)) nextPending.push(candidate);
				}
			}
		}),
	);
	if (nextPending.length > 0) {
		await expandExtendedTsconfigs({
			...props,
			pendingTsconfigs: [...new Set(nextPending)],
		});
	}
}

async function collectResolutionDependencies(
	resolvedRoot: string,
	absoluteFilePaths: readonly string[],
): Promise<{
	readonly configPaths: readonly string[];
	readonly trackedDirectories: readonly string[];
}> {
	const configPaths = new Set<string>(
		workspaceRootConfigNames.map((configName) => path.join(resolvedRoot, configName)),
	);
	const trackedDirectories = new Set<string>([
		resolvedRoot,
		path.join(resolvedRoot, 'node_modules'),
	]);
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

	const canonicalRoot = await realpath(resolvedRoot).catch(() => resolvedRoot);
	const uniqueStartDirectories = [...new Set([resolvedRoot, ...startDirectories.flat()])];
	await Promise.all(
		uniqueStartDirectories.map((startDirectory) => {
			const boundaryRoot = isWithinDirectory(resolvedRoot, startDirectory)
				? resolvedRoot
				: isWithinDirectory(canonicalRoot, startDirectory)
					? canonicalRoot
					: resolvedRoot;
			return walkResolutionChain({
				currentDirectory: startDirectory,
				resolvedRoot: boundaryRoot,
				insideRoot: isWithinDirectory(boundaryRoot, startDirectory),
				visitedInsideRoot,
				visitedOutsideRoot,
				configPaths,
				trackedDirectories,
			});
		}),
	);

	const initialTsconfigs = [...configPaths].filter((configPath) =>
		path.basename(configPath).startsWith('tsconfig'),
	);
	await expandExtendedTsconfigs({
		resolvedRoot,
		configPaths,
		visitedTsconfigs: new Set<string>(),
		pendingTsconfigs: initialTsconfigs,
	});

	return {
		configPaths: [...configPaths].toSorted((left, right) => left.localeCompare(right)),
		trackedDirectories: [...trackedDirectories].toSorted((left, right) =>
			left.localeCompare(right),
		),
	};
}

async function hashFile(
	absolutePath: string,
	fileHashes: Map<string, Promise<string | null>>,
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

async function hashDirectoryEntries(
	directoryPath: string,
	directoryDigests: Map<string, Promise<string>>,
): Promise<string> {
	const existing = directoryDigests.get(directoryPath);
	if (existing !== undefined) return existing;
	const pending = readdir(directoryPath).then(
		(entries) =>
			sha256Hex(JSON.stringify(entries.toSorted((left, right) => left.localeCompare(right)))),
		() => 'missing',
	);
	directoryDigests.set(directoryPath, pending);
	return pending;
}

async function computeFingerprint(props: {
	readonly inputPaths: readonly string[];
	readonly configPaths: readonly string[];
	readonly trackedDirectories: readonly string[];
	readonly lookupMemo: ProofBundleLookupMemo;
}): Promise<string | null> {
	if (props.inputPaths.length === 0) return null;
	const [inputDigests, configDigests, directoryDigests] = await Promise.all([
		Promise.all(
			props.inputPaths.map(async (inputPath) => {
				const digest = await hashFile(inputPath, props.lookupMemo.fileHashes);
				return [inputPath, digest] as const;
			}),
		),
		Promise.all(
			props.configPaths.map(async (configPath) => {
				const digest = await hashFile(configPath, props.lookupMemo.fileHashes);
				return [configPath, digest ?? 'missing'] as const;
			}),
		),
		Promise.all(
			props.trackedDirectories.map(async (directoryPath) => {
				const digest = await hashDirectoryEntries(directoryPath, props.lookupMemo.directoryDigests);
				return [directoryPath, digest] as const;
			}),
		),
	]);
	if (inputDigests.some(([, digest]) => digest === null)) return null;
	return sha256Hex(
		JSON.stringify({
			inputs: inputDigests,
			configs: configDigests,
			directories: directoryDigests,
		}),
	);
}

async function snapshotPreCompileState(props: {
	readonly filePaths: readonly string[];
	readonly directoryPaths: readonly string[];
}): Promise<{
	readonly fileDigests: ReadonlyMap<string, string | null>;
	readonly directoryDigests: ReadonlyMap<string, string>;
}> {
	const freshMemo = createProofBundleLookupMemo();
	const [fileEntries, directoryEntries] = await Promise.all([
		Promise.all(
			props.filePaths.map(async (filePath) => {
				const digest = await hashFile(filePath, freshMemo.fileHashes);
				return [filePath, digest] as const;
			}),
		),
		Promise.all(
			props.directoryPaths.map(async (directoryPath) => {
				const digest = await hashDirectoryEntries(directoryPath, freshMemo.directoryDigests);
				return [directoryPath, digest] as const;
			}),
		),
	]);
	return {
		fileDigests: new Map(fileEntries),
		directoryDigests: new Map(directoryEntries),
	};
}

async function isPublicationSnapshotStable(props: {
	readonly resolvedRoot: string;
	readonly preCompileFiles: ReadonlyMap<string, string | null>;
	readonly preCompileDirectories: ReadonlyMap<string, string>;
	readonly observedInputDigests: Readonly<Record<string, string>> | undefined;
	readonly postMemo: ProofBundleLookupMemo;
}): Promise<boolean> {
	// 1. Every file snapshotted before compile must retain its exact SHA-256 after compile.
	const preFileChecks = await Promise.all(
		[...props.preCompileFiles.entries()].map(async ([filePath, preDigest]) => {
			const postDigest = await hashFile(filePath, props.postMemo.fileHashes);
			return postDigest === preDigest;
		}),
	);
	if (preFileChecks.some((unchanged) => !unchanged)) return false;

	// 2. Every tracked directory snapshotted before compile must retain its exact entry listing.
	const preDirChecks = await Promise.all(
		[...props.preCompileDirectories.entries()].map(async ([directoryPath, preDigest]) => {
			const postDigest = await hashDirectoryEntries(directoryPath, props.postMemo.directoryDigests);
			return postDigest === preDigest;
		}),
	);
	if (preDirChecks.some((unchanged) => !unchanged)) return false;

	// 3. Every file digest observed by the compiler must match the fresh post-compile disk bytes.
	if (props.observedInputDigests !== undefined) {
		const observedChecks = await Promise.all(
			Object.entries(props.observedInputDigests).map(async ([rawPath, observedDigest]) => {
				const absolutePath = path.resolve(props.resolvedRoot, rawPath);
				const postDigest = await hashFile(absolutePath, props.postMemo.fileHashes);
				return postDigest !== null && postDigest === observedDigest;
			}),
		);
		if (observedChecks.some((unchanged) => !unchanged)) return false;
	}

	return true;
}

/** Strictly in-process memory cache keyed by build signature, input hashes, resolver configs, and ancestor dir listings. */
export function createProofBundleCache(props: {
	readonly compile: (request: ProofBundleCacheRequest) => Promise<CompiledProofBundle>;
}): ProofBundleCache {
	const memory = new Map<string, MemoryCacheEntry>();

	return {
		async getOrCompile(request, options): Promise<string> {
			const resolvedRoot = path.resolve(request.root);
			const cacheKey = requestCacheKey(request, resolvedRoot);
			const lookupMemo = options?.lookupMemo ?? createProofBundleLookupMemo();

			const existing = memory.get(cacheKey);
			let priorTrackedFiles: readonly string[] = [];
			let priorTrackedDirectories: readonly string[] = [];
			if (existing !== undefined) {
				const currentFingerprint = await computeFingerprint({
					inputPaths: existing.inputPaths,
					configPaths: existing.configPaths,
					trackedDirectories: existing.trackedDirectories,
					lookupMemo,
				});
				if (currentFingerprint !== null && currentFingerprint === existing.inputFingerprint)
					return existing.code;
				priorTrackedFiles = [...existing.inputPaths, ...existing.configPaths];
				priorTrackedDirectories = existing.trackedDirectories;
				memory.delete(cacheKey);
			}

			// Pre-compile snapshot uses fresh disk reads (never shared lookupMemo).
			const entryAbsolutePath = path.resolve(resolvedRoot, request.entry);
			const preDeps = await collectResolutionDependencies(resolvedRoot, [entryAbsolutePath]);
			const preCompileState = await snapshotPreCompileState({
				filePaths: [...new Set([entryAbsolutePath, ...preDeps.configPaths, ...priorTrackedFiles])],
				directoryPaths: [...new Set([...preDeps.trackedDirectories, ...priorTrackedDirectories])],
			});

			const compiled = await props.compile(request);
			if (compiled.inputPaths.some((inputPath) => !isCacheableInputPath(inputPath)))
				return compiled.code;

			const resolvedInputPaths = [
				...new Set([
					entryAbsolutePath,
					...compiled.inputPaths.map((inputPath) => path.resolve(resolvedRoot, inputPath)),
				]),
			].toSorted((left, right) => left.localeCompare(right));
			const postDeps = await collectResolutionDependencies(resolvedRoot, resolvedInputPaths);

			// Post-compile publication verification uses a dedicated fresh memo.
			const postMemo = createProofBundleLookupMemo();
			const postFingerprint = await computeFingerprint({
				inputPaths: resolvedInputPaths,
				configPaths: postDeps.configPaths,
				trackedDirectories: postDeps.trackedDirectories,
				lookupMemo: postMemo,
			});
			if (postFingerprint === null) return compiled.code;

			const stable = await isPublicationSnapshotStable({
				resolvedRoot,
				preCompileFiles: preCompileState.fileDigests,
				preCompileDirectories: preCompileState.directoryDigests,
				observedInputDigests: compiled.observedInputDigests,
				postMemo,
			});
			if (stable) {
				memory.set(cacheKey, {
					code: compiled.code,
					inputPaths: resolvedInputPaths,
					configPaths: postDeps.configPaths,
					trackedDirectories: postDeps.trackedDirectories,
					inputFingerprint: postFingerprint,
				});
			}
			return compiled.code;
		},
	};
}
