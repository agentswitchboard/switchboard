import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
	buildDurationManifestFromReports,
	collectReportFiles,
	normalizeReportFilePath,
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
