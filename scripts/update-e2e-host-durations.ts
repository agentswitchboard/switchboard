import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { z } from 'zod';

const vitestJsonReportSchema = z.object({
	testResults: z.array(
		z.object({
			name: z.string().min(1),
			startTime: z.number().finite(),
			endTime: z.number().finite(),
		}),
	),
});

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultManifestPath = path.join(
	repositoryRoot,
	'scripts',
	'vitest',
	'e2e-host-file-durations.json',
);

const repoDirectoryRoots = ['packages/', 'scripts/'] as const;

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

async function collectJsonFilesInDirectory(directoryPath: string): Promise<readonly string[]> {
	const entries = await readdir(directoryPath, { withFileTypes: true });
	const nestedGroups = await Promise.all(
		entries.map(async (entry): Promise<readonly string[]> => {
			const entryPath = path.join(directoryPath, entry.name);
			if (entry.isDirectory()) {
				return await collectJsonFilesInDirectory(entryPath);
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
	const groups = await Promise.all(
		inputPaths.map(async (inputPath): Promise<readonly string[]> => {
			const resolved = path.resolve(inputPath);
			const info = await stat(resolved);
			if (!info.isDirectory()) {
				return [resolved];
			}
			return await collectJsonFilesInDirectory(resolved);
		}),
	);
	return groups.flat().toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

export async function buildDurationManifestFromReports(
	reportFiles: readonly string[],
	rootPath: string = repositoryRoot,
): Promise<Readonly<Record<string, number>>> {
	const reports = await Promise.all(
		reportFiles.map(async (reportFile) => {
			const rawContent = await readFile(reportFile, 'utf8');
			const parsed: unknown = JSON.parse(rawContent);
			return vitestJsonReportSchema.parse(parsed);
		}),
	);

	const millisecondsByFile = new Map<string, number>();
	for (const report of reports) {
		for (const testResult of report.testResults) {
			const relativePath = normalizeReportFilePath(testResult.name, rootPath);
			const durationMs = Math.max(0, testResult.endTime - testResult.startTime);
			millisecondsByFile.set(
				relativePath,
				(millisecondsByFile.get(relativePath) ?? 0) + durationMs,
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
	const reportFiles = await collectReportFiles(inputs);
	if (reportFiles.length === 0) {
		throw new Error('No Vitest JSON report files found in the provided paths.');
	}

	const manifest = await buildDurationManifestFromReports(reportFiles, repositoryRoot);
	const fileCount = Object.keys(manifest).length;
	const serialized = `${JSON.stringify(manifest, null, '\t')}\n`;
	await writeFile(outPath, serialized, 'utf8');
	process.stdout.write(
		`Wrote ${String(fileCount)} file durations from ${String(reportFiles.length)} report(s) to ${path.relative(repositoryRoot, outPath)}\n`,
	);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	await main();
}
