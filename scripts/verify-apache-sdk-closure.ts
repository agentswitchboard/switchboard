/** Packs the four public Apache-2.0 packages and rejects any FSL-1.1-ALv2 code inside the tarballs.
 * Run from the repository root after a build: pnpm exec tsx scripts/verify-apache-sdk-closure.ts
 */
import { execFile } from 'node:child_process';
import { hash } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { z } from 'zod';

import {
	apacheSdkPackageNames,
	fslDependencyDeclarations,
	loadedModuleSpecifiers,
	publishedDependencyFields,
	referencesFslWorkspacePackage,
} from './audit-portal-architecture.ts';
import { withClosureScratch } from './closure-scratch-lifecycle.ts';

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const apacheLicenseSha512 =
	'dc6b68d13b8cf959644b935f1192b02c71aa7a5cf653bd43b4480fa89eec8d4d3f16a2278ec8c3b40ab1fdb233b3173a78fd83590d6f739e0c9e8ff56c282557';

const packedManifestSchema = z.looseObject({
	license: z.literal('Apache-2.0'),
	private: z.literal(false),
	publishConfig: z.looseObject({ access: z.literal('public') }),
	author: z.literal('Shravan Sunder, doing business as AskLuna'),
});

const sourceMapSchema = z.looseObject({
	sourceRoot: z.string().optional(),
	sources: z.array(z.string().nullable()),
});

/** One file of a packed tarball. `path` is relative to the tarball's `package/` root. */
export interface PackedApacheSdkFile {
	readonly path: string;
	readonly sourceText: string;
}

export interface PackedApacheSdkTarball {
	readonly packageName: string;
	readonly files: readonly PackedApacheSdkFile[];
}

function parseJson(sourceText: string): unknown {
	try {
		return JSON.parse(sourceText);
	} catch {
		return undefined;
	}
}

function collectPackedManifestViolations(
	sourceText: string | undefined,
	manifestPath: string,
): readonly string[] {
	const parsed = packedManifestSchema.safeParse(parseJson(sourceText ?? ''));
	if (!parsed.success) {
		return parsed.error.issues.map(
			(issue) => `package.json: invalid ${issue.path.join('.') || 'manifest'}`,
		);
	}
	return fslDependencyDeclarations(parsed.data, manifestPath, publishedDependencyFields).map(
		(declaration) => `package.json: declares ${declaration}`,
	);
}

function collectSourceMapViolations(
	file: PackedApacheSdkFile,
	repositoryPath: string,
): readonly string[] {
	const parsed = sourceMapSchema.safeParse(parseJson(file.sourceText));
	if (!parsed.success) return [`${file.path}: invalid source map`];
	const { sourceRoot, sources } = parsed.data;
	return sources.flatMap((source) => {
		if (source === null) return [];
		const location = path.posix.join(sourceRoot ?? '', source);
		const reference = location.startsWith('.') ? location : `./${location}`;
		return referencesFslWorkspacePackage(reference, repositoryPath)
			? [`${file.path}: source map includes ${source}`]
			: [];
	});
}

function collectEmittedFileViolations(
	file: PackedApacheSdkFile,
	packageName: string,
): readonly string[] {
	const repositoryPath = `packages/${packageName}/${file.path}`;
	const namedPackages = [
		...new Set(file.sourceText.match(/@agent-collaboration\/[a-z0-9-]+/gu)),
	].filter((name) => referencesFslWorkspacePackage(name, repositoryPath));
	const violations = namedPackages.map((name) => `${file.path}: names ${name}`);
	if (file.path.endsWith('.map')) {
		return [...violations, ...collectSourceMapViolations(file, repositoryPath)];
	}
	// The bundler marks each inlined module with its path from the package root.
	const inlinedModules = [...file.sourceText.matchAll(/^\s*\/\/#region (\.\.?\/\S+)/gmu)].flatMap(
		(match) => match[1] ?? [],
	);
	return [
		...violations,
		...loadedModuleSpecifiers(repositoryPath, file.sourceText)
			.filter((specifier) => referencesFslWorkspacePackage(specifier, repositoryPath))
			.map((specifier) => `${file.path}: imports ${specifier}`),
		...inlinedModules
			.filter((module) =>
				referencesFslWorkspacePackage(module, `packages/${packageName}/package.json`),
			)
			.map((module) => `${file.path}: bundles ${module}`),
	];
}

/** Every way a packed tarball breaks the Apache-2.0 contract: manifest, license text or FSL code. */
export function collectPackedApacheSdkTarballViolations(
	tarball: PackedApacheSdkTarball,
): readonly string[] {
	const { packageName, files } = tarball;
	const textAt = (filePath: string): string | undefined =>
		files.find((file) => file.path === filePath)?.sourceText;
	const emittedFiles = files.filter(
		(file) => file.path.startsWith('dist/') && /\.(?:[cm]?js|d\.[cm]?ts|map)$/u.test(file.path),
	);
	return [
		...collectPackedManifestViolations(
			textAt('package.json'),
			`packages/${packageName}/package.json`,
		),
		...(hash('sha512', textAt('LICENSE') ?? '') === apacheLicenseSha512
			? []
			: ['LICENSE: not the Apache-2.0 text']),
		...(emittedFiles.some((file) => /\.[cm]?js$/u.test(file.path))
			? []
			: ['dist: no emitted JavaScript']),
		...emittedFiles.flatMap((file) => collectEmittedFileViolations(file, packageName)),
	].map((violation) => `${packageName}: ${violation}`);
}

async function readPackedFiles(packageRoot: string): Promise<readonly PackedApacheSdkFile[]> {
	const entries = await readdir(packageRoot, { recursive: true, withFileTypes: true });
	return Promise.all(
		entries
			.filter((entry) => entry.isFile())
			.map(async (entry): Promise<PackedApacheSdkFile> => {
				const location = path.join(entry.parentPath, entry.name);
				return {
					path: path.relative(packageRoot, location).split(path.sep).join('/'),
					sourceText: await readFile(location, 'utf8'),
				};
			}),
	);
}

async function packApacheSdk(
	packageName: string,
	scratch: string,
): Promise<PackedApacheSdkTarball> {
	const tarball = path.join(scratch, `${packageName}.tgz`);
	const extracted = path.join(scratch, 'extracted', packageName);
	// A prepack script rebuilds the whole workspace; the check gate has already built it.
	await execFileAsync(
		'pnpm',
		[
			'--config.ignore-scripts=true',
			'--dir',
			path.join(repositoryRoot, 'packages', packageName),
			'pack',
			'--out',
			tarball,
		],
		{ cwd: repositoryRoot },
	);
	await mkdir(extracted, { recursive: true });
	await execFileAsync('tar', ['-xzf', tarball, '-C', extracted]);
	return { packageName, files: await readPackedFiles(path.join(extracted, 'package')) };
}

export async function verifyApacheSdkClosure(): Promise<void> {
	await withClosureScratch(
		{ prefix: 'apache-sdk-closure-', keepScratch: process.argv.includes('--keep-scratch') },
		async ({ scratch }) => {
			const tarballs = await Promise.all(
				[...apacheSdkPackageNames].map((packageName) => packApacheSdk(packageName, scratch)),
			);
			const violations = tarballs.flatMap(collectPackedApacheSdkTarballViolations);
			if (violations.length > 0) {
				throw new Error(`Apache-2.0 SDK packed closure failed:\n${violations.join('\n')}`);
			}
			const fileCount = tarballs.reduce((total, tarball) => total + tarball.files.length, 0);
			process.stdout.write(
				`Apache-2.0 SDK packed closure: passed (${String(tarballs.length)} tarballs, ${String(fileCount)} files, no FSL-1.1-ALv2 package)\n`,
			);
		},
	);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	try {
		await verifyApacheSdkClosure();
	} catch (error) {
		process.stderr.write(`${String(error)}\n`);
		process.exitCode = 1;
	}
}
