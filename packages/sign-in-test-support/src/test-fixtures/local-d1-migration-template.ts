import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
	chmod,
	cp,
	lstat,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import {
	localD1MigrationAbortMessage,
	localSignInCompatibilityDate,
	localSignInDatabaseId,
	runLiveLocalSignInMigrations,
	writeLocalSignInWranglerConfig,
} from '#sign-in-test-support/test-fixtures/local-d1-migration-process';
import {
	normalizeUnknownError,
	StartupAbortedError,
	StartupCleanupError,
} from '#sign-in-test-support/test-fixtures/startup-abort-race';

const wranglerPackageJsonSchema = z.object({
	version: z.string().min(1),
});

export const prebuiltD1TemplateStateFileSchema = z.strictObject({
	relativePath: z.string().min(1),
	sha256: z.string().regex(/^[a-f0-9]{64}$/u),
});
export type PrebuiltD1TemplateStateFile = z.infer<typeof prebuiltD1TemplateStateFileSchema>;

export const prebuiltD1TemplateManifestSchema = z.strictObject({
	version: z.literal(1),
	inputDigest: z.string().regex(/^[a-f0-9]{64}$/u),
	databaseId: z.literal(localSignInDatabaseId),
	wranglerVersion: z.string().min(1),
	stateDirectory: z.string().min(1),
	logPath: z.string().min(1),
	stateFiles: z.array(prebuiltD1TemplateStateFileSchema).min(1),
});
export type PrebuiltD1TemplateManifest = z.infer<typeof prebuiltD1TemplateManifestSchema>;

export interface LocalD1MigrationInputDigest {
	readonly inputDigest: string;
	readonly wranglerVersion: string;
	readonly migrationFiles: readonly string[];
}

export interface PrebuiltLocalD1TemplateCopyHooks {
	/** Test-only hook invoked after manifest verification and before staging copy begins. */
	readonly beforeStageCopy?: () => Promise<void> | void;
	/** Test-only hook invoked after staging copy finishes and before staged verification/publish. */
	readonly afterStageCopy?: (stagingStateDirectory: string) => Promise<void> | void;
	/** Test-only hook invoked after atomic publish to persistRoot and before cleanup finishes. */
	readonly afterPublish?: () => Promise<void> | void;
	/** Test-only path removal seam for proving fail-closed rollback error propagation. */
	readonly removePath?: (targetPath: string) => Promise<void>;
}

let registeredPrebuiltLocalD1TemplateManifestPath: string | null = null;

export function registerPrebuiltLocalD1TemplateManifest(manifestPath: string | null): void {
	registeredPrebuiltLocalD1TemplateManifestPath = manifestPath;
}

export function getRegisteredPrebuiltLocalD1TemplateManifestPath(): string | null {
	return registeredPrebuiltLocalD1TemplateManifestPath;
}

function compareLexicographically(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

function sha256Bytes(bytes: Buffer): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function isSafeRelativeStatePath(relativePath: string): boolean {
	if (
		relativePath.length === 0 ||
		relativePath.startsWith('/') ||
		relativePath.includes('\0') ||
		relativePath.includes('\\')
	) {
		return false;
	}
	const segments = relativePath.split('/');
	return segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function hasV3SqliteFile(stateFiles: readonly PrebuiltD1TemplateStateFile[]): boolean {
	return stateFiles.some(
		(entry) => entry.relativePath.startsWith('v3/') && entry.relativePath.endsWith('.sqlite'),
	);
}

async function collectRegularFilesRecursive(
	rootDirectory: string,
	currentDirectory: string,
): Promise<readonly { readonly relativePath: string; readonly absolutePath: string }[]> {
	const entries = await readdir(currentDirectory, { withFileTypes: true });
	const nested = await Promise.all(
		entries.map(
			async (
				entry,
			): Promise<readonly { readonly relativePath: string; readonly absolutePath: string }[]> => {
				const entryPath = path.join(currentDirectory, entry.name);
				if (entry.isSymbolicLink()) {
					throw new Error(`Refusing symlink in local D1 migration path: ${entryPath}`);
				}
				if (entry.isDirectory()) {
					return await collectRegularFilesRecursive(rootDirectory, entryPath);
				}
				if (entry.isFile()) {
					const relativePath = path.relative(rootDirectory, entryPath).split(path.sep).join('/');
					return [{ relativePath, absolutePath: entryPath }];
				}
				throw new Error(`Refusing non-regular entry in local D1 migration path: ${entryPath}`);
			},
		),
	);
	return nested
		.flat()
		.toSorted((left, right) => compareLexicographically(left.relativePath, right.relativePath));
}

async function collectDirectoryFileHashes(
	directory: string,
): Promise<readonly PrebuiltD1TemplateStateFile[]> {
	const stats = await lstat(directory);
	if (!stats.isDirectory() || stats.isSymbolicLink()) {
		throw new Error(`Expected regular directory for local D1 state: ${directory}`);
	}
	const files = await collectRegularFilesRecursive(directory, directory);
	return await Promise.all(
		files.map(async (file): Promise<PrebuiltD1TemplateStateFile> => {
			const bytes = await readFile(file.absolutePath);
			return {
				relativePath: file.relativePath,
				sha256: sha256Bytes(bytes),
			};
		}),
	);
}

async function enforcePrivateDirectoryPermissions(directory: string): Promise<void> {
	await chmod(directory, 0o700);
	const entries = await readdir(directory, { withFileTypes: true });
	await Promise.all(
		entries.map(async (entry): Promise<void> => {
			const entryPath = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				await enforcePrivateDirectoryPermissions(entryPath);
				return;
			}
			if (entry.isFile()) {
				await chmod(entryPath, 0o600);
			}
		}),
	);
}

export async function computeLocalD1MigrationInputDigest(
	repositoryRoot: string,
): Promise<LocalD1MigrationInputDigest> {
	const migrationsDirectory = path.join(repositoryRoot, 'packages/sign-in-core/drizzle');
	const migrationsStats = await lstat(migrationsDirectory);
	if (!migrationsStats.isDirectory() || migrationsStats.isSymbolicLink()) {
		throw new Error(`Missing local D1 migrations directory: ${migrationsDirectory}`);
	}

	const wranglerPackageJsonPath = path.join(
		repositoryRoot,
		'packages/sign-in-test-support/node_modules/wrangler/package.json',
	);
	const [files, wranglerPackageRaw] = await Promise.all([
		collectRegularFilesRecursive(migrationsDirectory, migrationsDirectory),
		readFile(wranglerPackageJsonPath, 'utf8'),
	]);
	if (files.length === 0) {
		throw new Error(`Local D1 migrations directory is empty: ${migrationsDirectory}`);
	}
	const parsedWrangler = wranglerPackageJsonSchema.parse(JSON.parse(wranglerPackageRaw));
	const fileBytesList = await Promise.all(files.map((file) => readFile(file.absolutePath)));

	const digest = createHash('sha256');
	digest.update('switchboard-local-d1-migration-input-v1\0');
	digest.update(`databaseId:${localSignInDatabaseId}\0`);
	digest.update(`compatibilityDate:${localSignInCompatibilityDate}\0`);
	digest.update(`wranglerVersion:${parsedWrangler.version}\0`);
	for (const [index, file] of files.entries()) {
		const bytes = fileBytesList[index];
		if (bytes === undefined) {
			throw new Error(`Missing migration file bytes for ${file.relativePath}`);
		}
		digest.update(`file:${file.relativePath}\0length:${String(bytes.byteLength)}\0`);
		digest.update(bytes);
		digest.update('\0');
	}

	return {
		inputDigest: digest.digest('hex'),
		wranglerVersion: parsedWrangler.version,
		migrationFiles: files.map((file) => file.relativePath),
	};
}

export async function preparePrebuiltLocalD1Template(
	repositoryRoot: string,
	targetDirectory: string,
): Promise<string> {
	const liveInput = await computeLocalD1MigrationInputDigest(repositoryRoot);
	const persistRoot = path.join(targetDirectory, 'state');
	const configPath = await writeLocalSignInWranglerConfig({
		repositoryRoot,
		runtimeDirectory: targetDirectory,
	});
	await runLiveLocalSignInMigrations({
		repositoryRoot,
		runtimeDirectory: targetDirectory,
		configPath,
		persistRoot,
	});

	const stateFiles = await collectDirectoryFileHashes(persistRoot);
	if (!hasV3SqliteFile(stateFiles)) {
		throw new Error(
			`Prebuilt local D1 template produced no .sqlite file under ${path.join(persistRoot, 'v3')}`,
		);
	}
	const logPath = path.join(targetDirectory, 'migration-apply.log');
	const logStats = await lstat(logPath);
	if (!logStats.isFile() || logStats.isSymbolicLink()) {
		throw new Error(`Expected regular migration-apply.log at ${logPath}`);
	}

	const manifest = prebuiltD1TemplateManifestSchema.parse({
		version: 1,
		inputDigest: liveInput.inputDigest,
		databaseId: localSignInDatabaseId,
		wranglerVersion: liveInput.wranglerVersion,
		stateDirectory: persistRoot,
		logPath,
		stateFiles,
	});
	const manifestPath = path.join(targetDirectory, 'd1-template-manifest.json');
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, '\t')}\n`, {
		mode: 0o600,
		flag: 'wx',
	});
	return manifestPath;
}

function resolveTemplateManifestPath(): string | null {
	if (process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE === '1') return null;
	const envManifestPath = process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE;
	if (envManifestPath !== undefined) {
		return envManifestPath.length > 0 ? envManifestPath : null;
	}
	return registeredPrebuiltLocalD1TemplateManifestPath;
}

function matchesStateFilesExact(
	expected: readonly PrebuiltD1TemplateStateFile[],
	actual: readonly PrebuiltD1TemplateStateFile[],
): boolean {
	if (expected.length !== actual.length) return false;
	const sortedExpected = expected.toSorted((left, right) =>
		compareLexicographically(left.relativePath, right.relativePath),
	);
	for (const [index, actualEntry] of actual.entries()) {
		const expectedEntry = sortedExpected[index];
		if (
			expectedEntry === undefined ||
			expectedEntry.relativePath !== actualEntry.relativePath ||
			expectedEntry.sha256 !== actualEntry.sha256
		) {
			return false;
		}
	}
	return true;
}

async function loadVerifiedTemplate(props: {
	readonly manifestPath: string;
	readonly repositoryRoot: string;
}): Promise<{ readonly manifest: PrebuiltD1TemplateManifest; readonly logBytes: Buffer } | null> {
	const manifestStats = await lstat(props.manifestPath);
	if (!manifestStats.isFile() || manifestStats.isSymbolicLink()) return null;

	const parsedManifest = prebuiltD1TemplateManifestSchema.safeParse(
		JSON.parse(await readFile(props.manifestPath, 'utf8')),
	);
	if (!parsedManifest.success) return null;
	const manifest = parsedManifest.data;

	if (
		!path.isAbsolute(manifest.stateDirectory) ||
		!path.isAbsolute(manifest.logPath) ||
		!manifest.stateFiles.every((entry) => isSafeRelativeStatePath(entry.relativePath)) ||
		!hasV3SqliteFile(manifest.stateFiles)
	) {
		return null;
	}

	const liveInput = await computeLocalD1MigrationInputDigest(props.repositoryRoot);
	if (
		manifest.inputDigest !== liveInput.inputDigest ||
		manifest.wranglerVersion !== liveInput.wranglerVersion
	) {
		return null;
	}

	const actualStateFiles = await collectDirectoryFileHashes(manifest.stateDirectory);
	if (!matchesStateFilesExact(manifest.stateFiles, actualStateFiles)) {
		return null;
	}

	const logStats = await lstat(manifest.logPath);
	if (!logStats.isFile() || logStats.isSymbolicLink()) return null;
	const logBytes = await readFile(manifest.logPath);
	return { manifest, logBytes };
}

async function runRollbackRemovals(
	paths: readonly string[],
	removePath: (targetPath: string) => Promise<void>,
	index = 0,
	collected: readonly Error[] = [],
): Promise<readonly Error[]> {
	const targetPath = paths[index];
	if (targetPath === undefined) return collected;
	try {
		await removePath(targetPath);
		return await runRollbackRemovals(paths, removePath, index + 1, collected);
	} catch (error) {
		return await runRollbackRemovals(paths, removePath, index + 1, [
			...collected,
			normalizeUnknownError(error),
		]);
	}
}

export async function tryCopyPrebuiltLocalD1Template(props: {
	readonly repositoryRoot: string;
	readonly runtimeDirectory: string;
	readonly persistRoot: string;
	readonly signal?: AbortSignal;
	readonly hooks?: PrebuiltLocalD1TemplateCopyHooks;
}): Promise<boolean> {
	if (props.signal?.aborted) throw new StartupAbortedError(localD1MigrationAbortMessage);
	const manifestPath = resolveTemplateManifestPath();
	if (manifestPath === null) return false;

	let verified: { readonly manifest: PrebuiltD1TemplateManifest; readonly logBytes: Buffer } | null;
	try {
		verified = await loadVerifiedTemplate({
			manifestPath,
			repositoryRoot: props.repositoryRoot,
		});
	} catch {
		return false;
	}
	if (props.signal?.aborted) throw new StartupAbortedError(localD1MigrationAbortMessage);
	if (verified === null) return false;

	await props.hooks?.beforeStageCopy?.();
	if (props.signal?.aborted) throw new StartupAbortedError(localD1MigrationAbortMessage);

	const removePath =
		props.hooks?.removePath ??
		((targetPath: string): Promise<void> => rm(targetPath, { recursive: true, force: true }));
	const logDestination = path.join(props.runtimeDirectory, 'migration-apply.log');
	let stagingParent: string | null = null;
	let publishedPersistRoot = false;
	let logWriteAttempted = false;

	try {
		stagingParent = await mkdtemp(path.join(props.runtimeDirectory, '.d1-state-stage-'));
		await chmod(stagingParent, 0o700);
		const stagingStateDirectory = path.join(stagingParent, 'state');

		await cp(verified.manifest.stateDirectory, stagingStateDirectory, {
			recursive: true,
			force: false,
			errorOnExist: true,
			dereference: false,
			verbatimSymlinks: true,
		});
		await props.hooks?.afterStageCopy?.(stagingStateDirectory);
		if (props.signal?.aborted) {
			throw new StartupAbortedError(localD1MigrationAbortMessage);
		}

		// Re-verify the caller-owned staged copy before publishing to eliminate source TOCTOU.
		const stagedStateFiles = await collectDirectoryFileHashes(stagingStateDirectory);
		if (!matchesStateFilesExact(verified.manifest.stateFiles, stagedStateFiles)) {
			throw new Error('Staged local D1 template copy failed content verification');
		}
		await enforcePrivateDirectoryPermissions(stagingStateDirectory);
		if (props.signal?.aborted) {
			throw new StartupAbortedError(localD1MigrationAbortMessage);
		}

		await rename(stagingStateDirectory, props.persistRoot);
		publishedPersistRoot = true;
		logWriteAttempted = true;
		await writeFile(logDestination, verified.logBytes, { mode: 0o600 });
		await props.hooks?.afterPublish?.();
		if (props.signal?.aborted) {
			throw new StartupAbortedError(localD1MigrationAbortMessage);
		}
		await removePath(stagingParent);
		if (!existsSync(stagingParent)) {
			stagingParent = null;
		}
		if (props.signal?.aborted) {
			throw new StartupAbortedError(localD1MigrationAbortMessage);
		}
		return true;
	} catch (error) {
		const pathsToRemove: string[] = [];
		if (logWriteAttempted) pathsToRemove.push(logDestination);
		if (publishedPersistRoot) pathsToRemove.push(props.persistRoot);
		if (stagingParent !== null) pathsToRemove.push(stagingParent);

		const cleanupErrors = await runRollbackRemovals(pathsToRemove, removePath);
		if (cleanupErrors.length > 0) {
			throw new StartupCleanupError('Local D1 template rollback failed', cleanupErrors, error);
		}
		const lingeringPaths = [
			...(existsSync(props.persistRoot) ? [props.persistRoot] : []),
			...(logWriteAttempted && existsSync(logDestination) ? [logDestination] : []),
			...(stagingParent !== null && existsSync(stagingParent) ? [stagingParent] : []),
		];
		if (lingeringPaths.length > 0) {
			throw new StartupCleanupError(
				'Local D1 template rollback left artifacts behind',
				lingeringPaths.map(
					(lingeringPath) => new Error(`Artifact still exists after rollback: ${lingeringPath}`),
				),
				error,
			);
		}
		if (error instanceof StartupAbortedError) throw error;
		return false;
	}
}
