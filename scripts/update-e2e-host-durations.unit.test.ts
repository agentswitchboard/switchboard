import {
	access,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
	buildDurationManifestFromReports,
	collectReportFiles,
	normalizeReportFilePath,
	writeDurationManifest,
} from './update-e2e-host-durations.ts';

interface ReportEntryInput {
	readonly name: string;
	readonly status?: string;
	readonly startTime: number;
	readonly endTime: number;
}

function makeReportJson(
	entries: readonly ReportEntryInput[],
	options: { readonly success?: boolean } = {},
): string {
	return JSON.stringify({
		success: options.success ?? true,
		testResults: entries.map((entry) => ({
			name: entry.name,
			status: entry.status ?? 'passed',
			startTime: entry.startTime,
			endTime: entry.endTime,
		})),
	});
}

describe('update-e2e-host-durations', () => {
	const temporaryDirectories: string[] = [];

	async function createTempDir(): Promise<string> {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'switchboard-e2e-durations-'));
		temporaryDirectories.push(dir);
		return dir;
	}

	afterEach(async () => {
		await Promise.all(
			temporaryDirectories.splice(0).map(async (directory) => {
				await rm(directory, { recursive: true, force: true });
			}),
		);
	});

	it('recursively collects JSON timing reports from nested gh run download subdirectories', async () => {
		// Arrange
		const tempRoot = await createTempDir();
		const shard1Dir = path.join(tempRoot, 'e2e-host-timings-1');
		const shard2NestedDir = path.join(tempRoot, 'e2e-host-timings-2', 'nested');
		await mkdir(shard1Dir, { recursive: true });
		await mkdir(shard2NestedDir, { recursive: true });

		const shard1Report = path.join(shard1Dir, 'e2e-host-shard-1.json');
		const shard2Report = path.join(shard2NestedDir, 'e2e-host-shard-2.json');
		const ignoredTextFile = path.join(shard1Dir, 'notes.txt');

		await Promise.all([
			writeFile(
				shard1Report,
				makeReportJson([
					{
						name: '/home/runner/work/switchboard/switchboard/packages/sign-in-test-support/src/fuzz/route-requests-part-1.host.e2e.test.ts',
						startTime: 1000,
						endTime: 197250,
					},
				]),
				'utf8',
			),
			writeFile(
				shard2Report,
				makeReportJson([
					{
						name: '/home/runner/work/switchboard/switchboard/packages/sign-in-test-support/src/sign-in-navigation.host.e2e.test.ts',
						startTime: 2000,
						endTime: 211240,
					},
				]),
				'utf8',
			),
			writeFile(ignoredTextFile, 'not a json report', 'utf8'),
		]);

		// Act
		const collected = await collectReportFiles([tempRoot]);
		const manifest = await buildDurationManifestFromReports(collected, {
			rootPath: '/local/repo/root',
			expectedTestFiles: [
				'packages/sign-in-test-support/src/fuzz/route-requests-part-1.host.e2e.test.ts',
				'packages/sign-in-test-support/src/sign-in-navigation.host.e2e.test.ts',
			],
		});

		// Assert
		const expectedRealPaths = await Promise.all([realpath(shard1Report), realpath(shard2Report)]);
		expect(collected).toEqual(expectedRealPaths.toSorted());
		expect(manifest).toEqual({
			'packages/sign-in-test-support/src/fuzz/route-requests-part-1.host.e2e.test.ts': 196.3,
			'packages/sign-in-test-support/src/sign-in-navigation.host.e2e.test.ts': 209.2,
		});
	});

	it('deduplicates directory + nested file, repeated CLI arguments, and symlinks by realpath', async () => {
		// Arrange
		const tempRoot = await createTempDir();
		const shardDir = path.join(tempRoot, 'e2e-host-timings-1');
		await mkdir(shardDir, { recursive: true });
		const reportPath = path.join(shardDir, 'e2e-host-shard-1.json');
		const symlinkPath = path.join(tempRoot, 'alias-shard-1.json');

		await writeFile(
			reportPath,
			makeReportJson([
				{
					name: '/repo/root/packages/sign-in-test-support/src/agent-issuer.host.e2e.test.ts',
					startTime: 0,
					endTime: 42000,
				},
			]),
			'utf8',
		);
		await symlink(reportPath, symlinkPath);

		// Act
		const collected = await collectReportFiles([tempRoot, reportPath, reportPath, symlinkPath]);
		const manifest = await buildDurationManifestFromReports([reportPath, symlinkPath, reportPath], {
			rootPath: '/repo/root',
		});

		// Assert
		expect(collected).toEqual([await realpath(reportPath)]);
		expect(manifest).toEqual({
			'packages/sign-in-test-support/src/agent-issuer.host.e2e.test.ts': 42,
		});
	});

	it('avoids symlink cycles and skips broken or non-JSON symlinks during recursive directory walk', async () => {
		// Arrange
		const tempRoot = await createTempDir();
		const nestedDir = path.join(tempRoot, 'shard-dir');
		await mkdir(nestedDir, { recursive: true });
		const validReport = path.join(nestedDir, 'valid.json');
		const nonJsonFile = path.join(nestedDir, 'readme.txt');
		await Promise.all([
			writeFile(
				validReport,
				makeReportJson([
					{
						name: '/repo/root/packages/sign-in-test-support/src/a.host.e2e.test.ts',
						startTime: 0,
						endTime: 1000,
					},
				]),
				'utf8',
			),
			writeFile(nonJsonFile, 'hello', 'utf8'),
		]);

		await symlink(tempRoot, path.join(nestedDir, 'cycle-to-root'));
		await symlink(path.join(tempRoot, 'does-not-exist.json'), path.join(nestedDir, 'broken.json'));
		await symlink(nonJsonFile, path.join(nestedDir, 'linked-readme.txt'));

		// Act
		const collected = await collectReportFiles([tempRoot]);

		// Assert
		expect(collected).toEqual([await realpath(validReport)]);
	});

	it('enforces complete host E2E coverage unconditionally across direct, symlink, dangling symlink, and custom --out destinations', async () => {
		// Arrange: temporary repository with 2 discoverable host E2E files and a 1-file passing report.
		const tempRepo = await createTempDir();
		const packagesSrcDir = path.join(tempRepo, 'packages', 'sign-in-test-support', 'src');
		const manifestDir = path.join(tempRepo, 'scripts', 'vitest');
		await mkdir(packagesSrcDir, { recursive: true });
		await mkdir(manifestDir, { recursive: true });

		const hostFileA = path.join(packagesSrcDir, 'a.host.e2e.test.ts');
		const hostFileB = path.join(packagesSrcDir, 'b.host.e2e.test.ts');
		const defaultManifest = path.join(manifestDir, 'e2e-host-file-durations.json');
		const existingOutSymlink = path.join(tempRepo, 'out-existing-link.json');
		const danglingOutSymlink = path.join(tempRepo, 'out-dangling-link.json');
		const customOutPath = path.join(tempRepo, 'custom-manifest.json');
		const oneFileReport = path.join(tempRepo, 'shard-1.json');
		const twoFileReport = path.join(tempRepo, 'all-shards.json');
		const originalContent =
			'{\n\t"packages/sign-in-test-support/src/original.host.e2e.test.ts": 99.9\n}\n';

		await Promise.all([
			writeFile(hostFileA, '// host test a\n', 'utf8'),
			writeFile(hostFileB, '// host test b\n', 'utf8'),
			writeFile(defaultManifest, originalContent, 'utf8'),
			writeFile(
				oneFileReport,
				makeReportJson([
					{
						name: hostFileA,
						startTime: 0,
						endTime: 15000,
					},
				]),
				'utf8',
			),
			writeFile(
				twoFileReport,
				makeReportJson([
					{
						name: hostFileA,
						startTime: 0,
						endTime: 15000,
					},
					{
						name: hostFileB,
						startTime: 0,
						endTime: 22500,
					},
				]),
				'utf8',
			),
		]);
		await symlink(defaultManifest, existingOutSymlink);

		const expectedPartialError =
			/Refusing partial duration manifest overwrite: missing 1 of 2 host E2E test file\(s\): packages\/sign-in-test-support\/src\/b\.host\.e2e\.test\.ts/u;

		// Act / Assert (a): existing default manifest (direct + symlink) rejects and preserves bytes.
		await expect(
			writeDurationManifest({
				inputs: [oneFileReport],
				outPath: defaultManifest,
				rootPath: tempRepo,
			}),
		).rejects.toThrow(expectedPartialError);
		await expect(
			writeDurationManifest({
				inputs: [oneFileReport],
				outPath: existingOutSymlink,
				rootPath: tempRepo,
			}),
		).rejects.toThrow(expectedPartialError);
		expect(await readFile(defaultManifest, 'utf8')).toBe(originalContent);

		// Act / Assert (b): missing default manifest (direct, dangling symlink, custom --out) rejects and leaves target absent.
		await rm(defaultManifest);
		await symlink(defaultManifest, danglingOutSymlink);
		await expect(
			writeDurationManifest({
				inputs: [oneFileReport],
				outPath: defaultManifest,
				rootPath: tempRepo,
			}),
		).rejects.toThrow(expectedPartialError);
		await expect(
			writeDurationManifest({
				inputs: [oneFileReport],
				outPath: danglingOutSymlink,
				rootPath: tempRepo,
			}),
		).rejects.toThrow(expectedPartialError);
		await expect(
			writeDurationManifest({
				inputs: [oneFileReport],
				outPath: customOutPath,
				rootPath: tempRepo,
			}),
		).rejects.toThrow(expectedPartialError);
		await expect(access(defaultManifest)).rejects.toThrow();
		await expect(access(customOutPath)).rejects.toThrow();

		// Act / Assert (c): complete 2-file report writes cleanly to custom --out.
		const result = await writeDurationManifest({
			inputs: [twoFileReport],
			outPath: customOutPath,
			rootPath: tempRepo,
		});
		expect(result).toEqual({
			fileCount: 2,
			reportCount: 1,
			outPath: customOutPath,
		});
		expect(JSON.parse(await readFile(customOutPath, 'utf8'))).toEqual({
			'packages/sign-in-test-support/src/a.host.e2e.test.ts': 15,
			'packages/sign-in-test-support/src/b.host.e2e.test.ts': 22.5,
		});
	});

	it('rejects failed Vitest reports and non-passed test file statuses', async () => {
		// Arrange
		const tempRoot = await createTempDir();
		const failedReport = path.join(tempRoot, 'failed.json');
		const failedEntryReport = path.join(tempRoot, 'failed-entry.json');

		await Promise.all([
			writeFile(
				failedReport,
				makeReportJson(
					[
						{
							name: '/repo/root/packages/sign-in-test-support/src/a.host.e2e.test.ts',
							startTime: 0,
							endTime: 5000,
						},
					],
					{ success: false },
				),
				'utf8',
			),
			writeFile(
				failedEntryReport,
				makeReportJson([
					{
						name: '/repo/root/packages/sign-in-test-support/src/b.host.e2e.test.ts',
						status: 'failed',
						startTime: 0,
						endTime: 5000,
					},
				]),
				'utf8',
			),
		]);

		// Act / Assert
		await expect(
			buildDurationManifestFromReports([failedReport], { rootPath: '/repo/root' }),
		).rejects.toThrow(/failed Vitest report/u);
		await expect(
			buildDurationManifestFromReports([failedEntryReport], { rootPath: '/repo/root' }),
		).rejects.toThrow(/non-passed test file/u);
	});

	it('rejects empty Vitest reports', async () => {
		// Arrange
		const tempRoot = await createTempDir();
		const emptyReport = path.join(tempRoot, 'empty.json');
		await writeFile(emptyReport, makeReportJson([]), 'utf8');

		// Act / Assert
		await expect(
			buildDurationManifestFromReports([emptyReport], { rootPath: '/repo/root' }),
		).rejects.toThrow(/empty Vitest report/u);
	});

	it('rejects duplicate normalized test file paths across distinct reports', async () => {
		// Arrange
		const tempRoot = await createTempDir();
		const reportA = path.join(tempRoot, 'shard-1.json');
		const reportB = path.join(tempRoot, 'shard-2.json');

		await Promise.all([
			writeFile(
				reportA,
				makeReportJson([
					{
						name: '/home/runner/work/switchboard/switchboard/packages/sign-in-test-support/src/agent-issuer.host.e2e.test.ts',
						startTime: 0,
						endTime: 10000,
					},
				]),
				'utf8',
			),
			writeFile(
				reportB,
				makeReportJson([
					{
						name: '/repo/root/packages/sign-in-test-support/src/agent-issuer.host.e2e.test.ts',
						startTime: 0,
						endTime: 12000,
					},
				]),
				'utf8',
			),
		]);

		// Act / Assert
		await expect(
			buildDurationManifestFromReports([reportA, reportB], { rootPath: '/repo/root' }),
		).rejects.toThrow(
			/Duplicate test file timing entry for packages\/sign-in-test-support\/src\/agent-issuer\.host\.e2e\.test\.ts/u,
		);
	});

	it('rejects partial/incomplete manifests when expected host E2E files are missing', async () => {
		// Arrange
		const tempRoot = await createTempDir();
		const partialReport = path.join(tempRoot, 'shard-1.json');
		await writeFile(
			partialReport,
			makeReportJson([
				{
					name: '/repo/root/packages/sign-in-test-support/src/a.host.e2e.test.ts',
					startTime: 0,
					endTime: 15000,
				},
			]),
			'utf8',
		);

		// Act / Assert
		await expect(
			buildDurationManifestFromReports([partialReport], {
				rootPath: '/repo/root',
				expectedTestFiles: [
					'packages/sign-in-test-support/src/a.host.e2e.test.ts',
					'packages/sign-in-test-support/src/b.host.e2e.test.ts',
					'packages/sign-in-test-support/src/c.host.e2e.test.ts',
				],
			}),
		).rejects.toThrow(
			/Refusing partial duration manifest overwrite: missing 2 of 3 host E2E test file\(s\): packages\/sign-in-test-support\/src\/b\.host\.e2e\.test\.ts, packages\/sign-in-test-support\/src\/c\.host\.e2e\.test\.ts/u,
		);
	});

	it('normalizes local, runner-absolute, and relative test paths to repository-relative POSIX keys', () => {
		expect(
			normalizeReportFilePath(
				'/repo/root/packages/sign-in-test-support/src/agent-issuer.host.e2e.test.ts',
				'/repo/root',
			),
		).toBe('packages/sign-in-test-support/src/agent-issuer.host.e2e.test.ts');
		expect(
			normalizeReportFilePath(
				'/home/runner/work/switchboard/switchboard/packages/tool-host-cloudflare/src/durable-workspace-authority/agent-removal.hegel.host.e2e.test.ts',
				'/Users/dev/switchboard',
			),
		).toBe(
			'packages/tool-host-cloudflare/src/durable-workspace-authority/agent-removal.hegel.host.e2e.test.ts',
		);
		expect(
			normalizeReportFilePath(
				'./packages/sign-in-test-support/src/fuzz/route-requests-part-5.host.e2e.test.ts',
				'/repo/root',
			),
		).toBe('packages/sign-in-test-support/src/fuzz/route-requests-part-5.host.e2e.test.ts');
	});
});
