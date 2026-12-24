import { spawn } from 'node:child_process';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stableSemanticVersionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

type JsonRecord = Record<string, unknown>;

interface ReleasePackageManifestSource {
	readonly manifestPath: string;
	readonly sourceText: string;
}

function parseJsonRecord(sourceText: string): JsonRecord {
	const parsedValue: unknown = JSON.parse(sourceText);
	if (typeof parsedValue !== 'object' || parsedValue === null || Array.isArray(parsedValue)) {
		throw new Error('Expected a JSON object.');
	}
	return parsedValue;
}

function isMissingFileError(error: unknown): boolean {
	return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export function parseReleaseVersion(candidateVersion: string): string {
	if (!stableSemanticVersionPattern.test(candidateVersion)) {
		throw new Error(
			`Release version must be a stable semantic version, received: ${candidateVersion}`,
		);
	}
	return candidateVersion;
}

export function renderNpmPackageVersion(sourceText: string, releaseVersion: string): string {
	const manifest = parseJsonRecord(sourceText);
	if (typeof manifest.name !== 'string' || !manifest.name.startsWith('@agent-collaboration/')) {
		throw new Error(
			'Release package manifest must declare an @agent-collaboration/* package name.',
		);
	}
	manifest.version = releaseVersion;
	return `${JSON.stringify(manifest, null, '\t')}\n`;
}

async function runRepositoryCommand(command: string, args: readonly string[]): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const child = spawn(command, args, {
			cwd: repositoryRoot,
			stdio: 'inherit',
		});
		child.once('error', reject);
		child.once('exit', (exitCode, signal) => {
			if (exitCode === 0) {
				resolve();
				return;
			}
			reject(
				new Error(
					`${command} ${args.join(' ')} failed with ${signal === null ? `exit code ${String(exitCode)}` : `signal ${signal}`}.`,
				),
			);
		});
	});
}

export async function updateReleaseFiles(
	targetRepositoryRoot: string,
	releaseVersion: string,
): Promise<void> {
	const packageDirectories = (
		await readdir(path.join(targetRepositoryRoot, 'packages'), {
			withFileTypes: true,
		})
	)
		.filter((directoryEntry) => directoryEntry.isDirectory())
		.map((directoryEntry) => directoryEntry.name);
	const packageManifestSources = (
		await Promise.all(
			packageDirectories.map(
				async (packageDirectory): Promise<ReleasePackageManifestSource | undefined> => {
					const manifestPath = path.join(
						targetRepositoryRoot,
						'packages',
						packageDirectory,
						'package.json',
					);
					let sourceText: string;
					try {
						sourceText = await readFile(manifestPath, 'utf8');
					} catch (error: unknown) {
						if (isMissingFileError(error)) return undefined;
						throw error;
					}
					const manifest = parseJsonRecord(sourceText);
					if (
						typeof manifest.name !== 'string' ||
						!manifest.name.startsWith('@agent-collaboration/') ||
						manifest.private === true
					) {
						return undefined;
					}
					return { manifestPath, sourceText };
				},
			),
		)
	).filter(
		(packageManifestSource): packageManifestSource is ReleasePackageManifestSource =>
			packageManifestSource !== undefined,
	);
	await Promise.all(
		packageManifestSources.map(async ({ manifestPath, sourceText }) => {
			await writeFile(manifestPath, renderNpmPackageVersion(sourceText, releaseVersion));
		}),
	);

	process.stdout.write(
		`[release-version] updated ${String(packageManifestSources.length)} npm manifests\n`,
	);
}

async function main(): Promise<void> {
	const positionalArguments = process.argv.slice(2).filter((argument) => argument !== '--');
	if (positionalArguments.length !== 1) {
		throw new Error('Usage: pnpm release:version -- <stable-version>');
	}
	const releaseVersion = parseReleaseVersion(positionalArguments[0] ?? '');
	await updateReleaseFiles(repositoryRoot, releaseVersion);
	await runRepositoryCommand('pnpm', ['install', '--lockfile-only']);
	await runRepositoryCommand('bash', ['scripts/check-package-version-sync.sh']);
	process.stdout.write(`[release-version] synchronized release ${releaseVersion}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	await main();
}
