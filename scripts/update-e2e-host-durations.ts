import type { Stats } from 'node:fs';
import { lstat, readdir, readFile, readlink, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { z } from 'zod';

const vitestJsonReportSchema = z.object({
	success: z.boolean(),
	testResults: z.array(
		z.object({
			name: z.string().min(1),
			status: z.string().min(1),
			startTime: z.number().finite(),
			endTime: z.number().finite(),
		}),
	),
});

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const defaultManifestPath = path.join(
	repositoryRoot,
	'scripts',
	'vitest',
	'e2e-host-file-durations.json',
);

const repoDirectoryRoots = ['packages/', 'scripts/'] as const;

export interface BuildDurationManifestOptions {
	readonly rootPath?: string;
	readonly expectedTestFiles?: readonly string[];
}

export interface WriteDurationManifestOptions {
	readonly inputs: readonly string[];
	readonly outPath: string;
	readonly defaultManifestPath?: string;
	readonly rootPath?: string;
	readonly expectedTestFiles?: readonly string[];
}

export interface WriteDurationManifestResult {
	readonly fileCount: number;
	readonly reportCount: number;
	readonly outPath: string;
}

async function followSymlinkChain(currentPath: string, visited: Set<string>): Promise<string> {
	const resolved = path.resolve(currentPath);
	if (visited.has(resolved)) {
		throw new Error(`Symlink loop detected while resolving path: ${resolved}`);
	}
	visited.add(resolved);

	let info: Stats;
	try {
		info = await lstat(resolved);
	} catch {
		return resolved;
	}
	if (!info.isSymbolicLink()) {
		return resolved;
	}

	const linkTarget = await readlink(resolved);
	const nextPath = path.resolve(path.dirname(resolved), linkTarget);
	return await followSymlinkChain(nextPath, visited);
}

async function canonicalizeExistingAncestor(targetPath: string): Promise<string> {
	const resolved = path.resolve(targetPath);
	try {
		return await realpath(resolved);
	} catch {
		const parent = path.dirname(resolved);
		if (parent === resolved) {
			return resolved;
		}
		return path.join(await canonicalizeExistingAncestor(parent), path.basename(resolved));
	}
}

export async function resolveCanonicalPath(targetPath: string): Promise<string> {
	const finalTarget = await followSymlinkChain(targetPath, new Set<string>());
	return await canonicalizeExistingAncestor(finalTarget);
}

export function normalizeReportFilePath(filePath: string, rootPath: string): string {
	const posixPath = filePath.split(path.sep).join('/');
	if (!path.isAbsolute(filePath)) {
		return posixPath.replace(/^\.\//u, '');
	}

	const relativePath = path.relative(rootPath, filePath).split(path.sep).join('/');
	if (!relativePath.startsWith('..') && !path.isAbsolute(relativePath)) {
		return relativePath;
	}

	for (const prefix of repoDirectoryRoots) {
		const marker = `/${prefix}`;
		const index = posixPath.indexOf(marker);
		if (index >= 0) {
			return posixPath.slice(index + 1);
		}
	}

	return posixPath;
}

export function roundDurationSeconds(milliseconds: number): number {
	const seconds = Math.max(0, milliseconds / 1000);
	return Math.round(seconds * 10) / 10;
}

async function collectJsonFilesInDirectory(
	directoryPath: string,
	visitedDirectories: Set<string>,
): Promise<readonly string[]> {
	let canonicalDir: string;
	try {
		canonicalDir = await realpath(directoryPath);
	} catch {
		return [];
	}
	if (visitedDirectories.has(canonicalDir)) {
		return [];
	}
	visitedDirectories.add(canonicalDir);

	const entries = await readdir(directoryPath, { withFileTypes: true });
	const nestedGroups = await Promise.all(
		entries.map(async (entry): Promise<readonly string[]> => {
			const entryPath = path.join(directoryPath, entry.name);
			if (entry.isDirectory()) {
				return await collectJsonFilesInDirectory(entryPath, visitedDirectories);
			}
			if (entry.isSymbolicLink()) {
				try {
					const targetInfo = await stat(entryPath);
					if (targetInfo.isDirectory()) {
						return await collectJsonFilesInDirectory(entryPath, visitedDirectories);
					}
					if (targetInfo.isFile() && entry.name.endsWith('.json')) {
						return [entryPath];
					}
				} catch {
					// Gracefully skip broken symlinks inside downloaded report trees.
					return [];
				}
				return [];
			}
			if (entry.isFile() && entry.name.endsWith('.json')) {
				return [entryPath];
			}
			return [];
		}),
	);
	return nestedGroups.flat();
}

export async function collectReportFiles(
	inputPaths: readonly string[],
): Promise<readonly string[]> {
	const visitedDirectories = new Set<string>();
	const groups = await Promise.all(
		inputPaths.map(async (inputPath): Promise<readonly string[]> => {
			const resolved = path.resolve(inputPath);
			const info = await stat(resolved);
			if (!info.isDirectory()) {
				return [resolved];
			}
			return await collectJsonFilesInDirectory(resolved, visitedDirectories);
		}),
	);
	const realPaths = await Promise.all(
		groups.flat().map(async (candidatePath) => await realpath(candidatePath)),
	);
	return [...new Set(realPaths)].toSorted((left, right) =>
		left < right ? -1 : left > right ? 1 : 0,
	);
}

async function collectHostE2eFilesInDirectory(
	directoryPath: string,
	rootPath: string,
): Promise<readonly string[]> {
	const entries = await readdir(directoryPath, { withFileTypes: true });
	const nestedGroups = await Promise.all(
		entries.map(async (entry): Promise<readonly string[]> => {
			const entryPath = path.join(directoryPath, entry.name);
			if (entry.isDirectory()) {
				if (entry.name === 'node_modules' || entry.name === 'dist') {
					return [];
				}
				return await collectHostE2eFilesInDirectory(entryPath, rootPath);
			}
			if (entry.isFile() && entry.name.endsWith('.host.e2e.test.ts')) {
				return [path.relative(rootPath, entryPath).split(path.sep).join('/')];
			}
			return [];
		}),
	);
	return nestedGroups.flat();
}

export async function discoverHostE2eTestFiles(
	rootPath: string = repositoryRoot,
): Promise<readonly string[]> {
	const packagesDir = path.join(rootPath, 'packages');
	const discovered = await collectHostE2eFilesInDirectory(packagesDir, rootPath);
	return discovered.toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

export async function buildDurationManifestFromReports(
	reportFiles: readonly string[],
	options: BuildDurationManifestOptions = {},
): Promise<Readonly<Record<string, number>>> {
	const rootPath = options.rootPath ?? repositoryRoot;
	const deduplicatedFiles = [
		...new Set(await Promise.all(reportFiles.map(async (filePath) => await realpath(filePath)))),
	].toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));

	const loadedReports = await Promise.all(
		deduplicatedFiles.map(async (reportFile) => {
			const rawContent = await readFile(reportFile, 'utf8');
			const parsed: unknown = JSON.parse(rawContent);
			const report = vitestJsonReportSchema.parse(parsed);
			return { reportFile, report };
		}),
	);

	const millisecondsByFile = new Map<string, number>();
	const sourceReportByFile = new Map<string, string>();

	for (const { reportFile, report } of loadedReports) {
		if (!report.success) {
			throw new Error(`Refusing to seed durations from failed Vitest report: ${reportFile}`);
		}
		if (report.testResults.length === 0) {
			throw new Error(`Refusing to seed durations from empty Vitest report: ${reportFile}`);
		}
		for (const testResult of report.testResults) {
			if (testResult.status !== 'passed') {
				throw new Error(
					`Refusing to seed durations from non-passed test file ${testResult.name} (status=${testResult.status}) in ${reportFile}`,
				);
			}
			const relativePath = normalizeReportFilePath(testResult.name, rootPath);
			const existingReport = sourceReportByFile.get(relativePath);
			if (existingReport !== undefined) {
				throw new Error(
					`Duplicate test file timing entry for ${relativePath} across reports: ${existingReport} and ${reportFile}`,
				);
			}
			sourceReportByFile.set(relativePath, reportFile);
			const durationMs = Math.max(0, testResult.endTime - testResult.startTime);
			millisecondsByFile.set(relativePath, durationMs);
		}
	}

	if (options.expectedTestFiles !== undefined) {
		const missingFiles = options.expectedTestFiles
			.filter((expectedFile) => !millisecondsByFile.has(expectedFile))
			.toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
		if (missingFiles.length > 0) {
			const preview = missingFiles.slice(0, 10).join(', ');
			const remainder =
				missingFiles.length > 10 ? ` (+${String(missingFiles.length - 10)} more)` : '';
			throw new Error(
				`Refusing partial duration manifest overwrite: missing ${String(missingFiles.length)} of ${String(options.expectedTestFiles.length)} host E2E test file(s): ${preview}${remainder}`,
			);
		}
	}

	const sortedEntries = [...millisecondsByFile.entries()]
		.toSorted(([leftPath], [rightPath]) =>
			leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0,
		)
		.map(([filePath, durationMs]): readonly [string, number] => [
			filePath,
			roundDurationSeconds(durationMs),
		]);

	return Object.fromEntries(sortedEntries);
}

export async function writeDurationManifest(
	options: WriteDurationManifestOptions,
): Promise<WriteDurationManifestResult> {
	const rootPath = options.rootPath ?? repositoryRoot;
	const targetDefaultManifest =
		options.defaultManifestPath ??
		path.join(rootPath, 'scripts', 'vitest', 'e2e-host-file-durations.json');
	const reportFiles = await collectReportFiles(options.inputs);
	if (reportFiles.length === 0) {
		throw new Error('No Vitest JSON report files found in the provided paths.');
	}

	const [canonicalOutputPath, canonicalDefaultPath] = await Promise.all([
		resolveCanonicalPath(options.outPath),
		resolveCanonicalPath(targetDefaultManifest),
	]);
	const expectedTestFiles =
		canonicalOutputPath === canonicalDefaultPath
			? (options.expectedTestFiles ?? (await discoverHostE2eTestFiles(rootPath)))
			: options.expectedTestFiles;

	const manifest = await buildDurationManifestFromReports(reportFiles, {
		rootPath,
		...(expectedTestFiles === undefined ? {} : { expectedTestFiles }),
	});
	const fileCount = Object.keys(manifest).length;
	const serialized = `${JSON.stringify(manifest, null, '\t')}\n`;
	await writeFile(options.outPath, serialized, 'utf8');
	return { fileCount, reportCount: reportFiles.length, outPath: options.outPath };
}

interface ParsedArgs {
	readonly outPath: string;
	readonly inputs: readonly string[];
}

function parseArgs(argv: readonly string[]): ParsedArgs {
	let outPath = defaultManifestPath;
	const inputs: string[] = [];

	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === undefined) {
			continue;
		}
		if (arg === '--out') {
			const nextArg = argv[index + 1];
			if (nextArg === undefined) {
				throw new Error('--out requires a file path');
			}
			outPath = path.resolve(nextArg);
			index += 1;
			continue;
		}
		inputs.push(arg);
	}

	if (inputs.length === 0) {
		throw new Error(
			'Usage: pnpm test:e2e:durations [--out <manifest.json>] <report-file-or-dir> [...more]',
		);
	}

	return { outPath, inputs };
}

async function main(): Promise<void> {
	const { outPath, inputs } = parseArgs(process.argv.slice(2));
	const result = await writeDurationManifest({ inputs, outPath });
	process.stdout.write(
		`Wrote ${String(result.fileCount)} file durations from ${String(result.reportCount)} report(s) to ${path.relative(repositoryRoot, result.outPath)}\n`,
	);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	await main();
}
