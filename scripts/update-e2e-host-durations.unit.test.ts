import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
	buildDurationManifestFromReports,
	collectReportFiles,
	normalizeReportFilePath,
} from './update-e2e-host-durations.ts';

describe('update-e2e-host-durations', () => {
	const temporaryDirectories: string[] = [];

	afterEach(async () => {
		await Promise.all(
			temporaryDirectories.splice(0).map(async (directory) => {
				await rm(directory, { recursive: true, force: true });
			}),
		);
	});

	it('recursively collects JSON timing reports from nested gh run download subdirectories', async () => {
		// Arrange
		const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'switchboard-e2e-durations-'));
		temporaryDirectories.push(tempRoot);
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
				JSON.stringify({
					testResults: [
						{
							name: '/home/runner/work/switchboard/switchboard/packages/sign-in-test-support/src/fuzz/route-requests-part-1.host.e2e.test.ts',
							startTime: 1000,
							endTime: 197250,
						},
					],
				}),
				'utf8',
			),
			writeFile(
				shard2Report,
				JSON.stringify({
					testResults: [
						{
							name: '/home/runner/work/switchboard/switchboard/packages/sign-in-test-support/src/sign-in-navigation.host.e2e.test.ts',
							startTime: 2000,
							endTime: 211240,
						},
					],
				}),
				'utf8',
			),
			writeFile(ignoredTextFile, 'not a json report', 'utf8'),
		]);

		// Act
		const collected = await collectReportFiles([tempRoot]);
		const manifest = await buildDurationManifestFromReports(collected, '/local/repo/root');

		// Assert
		expect(collected).toEqual([shard1Report, shard2Report]);
		expect(manifest).toEqual({
			'packages/sign-in-test-support/src/fuzz/route-requests-part-1.host.e2e.test.ts': 196.3,
			'packages/sign-in-test-support/src/sign-in-navigation.host.e2e.test.ts': 209.2,
		});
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
