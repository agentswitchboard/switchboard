import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { applyLocalSignInMigrations } from '#sign-in-test-support/test-fixtures/local-d1-migrations';
import {
	isProcessAlive,
	StartupAbortedError,
} from '#sign-in-test-support/test-fixtures/startup-abort-race';

const repositoryRoot = fileURLToPath(new URL('../../../../', import.meta.url));

it('rejects immediately with StartupAbortedError without spawning when signal is already aborted', async (): Promise<void> => {
	const runtimeDirectory = await mkdtemp(path.join(tmpdir(), '2026-12-d1-mig-preabort-'));
	try {
		const controller = new AbortController();
		controller.abort();
		let spawned = false;
		await expect(
			applyLocalSignInMigrations({
				repositoryRoot,
				runtimeDirectory,
				signal: controller.signal,
				migrationCommandOverride: {
					file: process.execPath,
					args: ['-e', 'setInterval(() => {}, 60000)'],
				},
				onProcessSpawned(): void {
					spawned = true;
				},
			}),
		).rejects.toThrow(StartupAbortedError);
		expect(spawned).toBe(false);
	} finally {
		await rm(runtimeDirectory, { recursive: true, force: true });
	}
});

it('terminates and joins a stalled migration child process before rejecting with StartupAbortedError', async (): Promise<void> => {
	const runtimeDirectory = await mkdtemp(path.join(tmpdir(), '2026-12-d1-mig-abort-'));
	try {
		const controller = new AbortController();
		const spawned = Promise.withResolvers<number>();
		const migrationPromise = applyLocalSignInMigrations({
			repositoryRoot,
			runtimeDirectory,
			signal: controller.signal,
			migrationCommandOverride: {
				file: process.execPath,
				args: ['-e', 'setInterval(() => {}, 60000)'],
			},
			onProcessSpawned(pid): void {
				spawned.resolve(pid);
			},
		});

		const pid = await spawned.promise;
		expect(isProcessAlive(pid)).toBe(true);

		controller.abort();

		let caught: unknown;
		try {
			await migrationPromise;
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(StartupAbortedError);
		// Child process must already have exited before applyLocalSignInMigrations rejected.
		expect(isProcessAlive(pid)).toBe(false);
	} finally {
		await rm(runtimeDirectory, { recursive: true, force: true });
	}
});

it('writes migration-apply.log and returns persistence path on normal exit 0', async (): Promise<void> => {
	const runtimeDirectory = await mkdtemp(path.join(tmpdir(), '2026-12-d1-mig-ok-'));
	try {
		const persistPath = await applyLocalSignInMigrations({
			repositoryRoot,
			runtimeDirectory,
			migrationCommandOverride: {
				file: process.execPath,
				args: ['-e', 'console.log("migration-ok")'],
			},
		});
		expect(persistPath).toBe(path.join(runtimeDirectory, 'state', 'v3'));
		const log = await readFile(path.join(runtimeDirectory, 'migration-apply.log'), 'utf8');
		expect(log).toContain('migration-ok');
		expect(log).toContain('EXIT_CODE=0');
	} finally {
		await rm(runtimeDirectory, { recursive: true, force: true });
	}
});
