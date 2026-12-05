import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { StartupAbortedError } from '#sign-in-test-support/test-fixtures/startup-abort-race';

export const localSignInDatabaseId = '00000000-0000-7000-8000-000000000001';
export const localSignInCompatibilityDate = '2026-08-15';
export const localD1MigrationAbortMessage = 'Local D1 migration aborted';

const migrationMaxBufferBytes = 4 * 1024 * 1024;

export interface MigrationCommandOverride {
	readonly file: string;
	readonly args: readonly string[];
}

export async function writeLocalSignInWranglerConfig(props: {
	readonly repositoryRoot: string;
	readonly runtimeDirectory: string;
	readonly migrationsFolder?: string;
}): Promise<string> {
	const configPath = path.join(props.runtimeDirectory, 'wrangler.json');
	await writeFile(
		configPath,
		JSON.stringify({
			name: 'sign-in-storage-proof',
			compatibility_date: localSignInCompatibilityDate,
			d1_databases: [
				{
					binding: 'DB',
					database_name: 'sign-in-proof',
					database_id: localSignInDatabaseId,
					migrations_dir:
						props.migrationsFolder ??
						path.join(props.repositoryRoot, 'packages/sign-in-core/drizzle'),
				},
			],
		}),
		{ mode: 0o600 },
	);
	return configPath;
}

function runMigrationChild(props: {
	readonly file: string;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly signal: AbortSignal | undefined;
	readonly onProcessSpawned: ((pid: number) => void) | undefined;
}): Promise<{ readonly stdout: string; readonly stderr: string }> {
	if (props.signal?.aborted) {
		return Promise.reject(new StartupAbortedError(localD1MigrationAbortMessage));
	}
	return new Promise<{ readonly stdout: string; readonly stderr: string }>((resolve, reject) => {
		const child = spawn(props.file, [...props.args], {
			cwd: props.cwd,
			env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];
		let totalBytes = 0;
		let maxBufferExceeded = false;
		let aborted = false;
		let settled = false;

		function cleanupAbortListener(): void {
			props.signal?.removeEventListener('abort', onAbort);
		}

		function terminateChild(): void {
			if (
				child.pid !== undefined &&
				!child.killed &&
				child.exitCode === null &&
				child.signalCode === null
			) {
				child.kill('SIGTERM');
			}
		}

		function onAbort(): void {
			aborted = true;
			terminateChild();
		}

		function appendChunk(target: Buffer[], chunk: Buffer | string): void {
			const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			totalBytes += buffer.byteLength;
			if (totalBytes > migrationMaxBufferBytes) {
				if (!maxBufferExceeded) {
					maxBufferExceeded = true;
					terminateChild();
				}
				return;
			}
			target.push(buffer);
		}

		child.stdout.on('data', (chunk: Buffer | string) => appendChunk(stdoutChunks, chunk));
		child.stderr.on('data', (chunk: Buffer | string) => appendChunk(stderrChunks, chunk));

		child.once('spawn', () => {
			if (child.pid !== undefined) props.onProcessSpawned?.(child.pid);
			if (props.signal?.aborted) onAbort();
		});

		child.once('error', (error: Error) => {
			if (settled) return;
			settled = true;
			cleanupAbortListener();
			reject(
				aborted && child.pid !== undefined
					? new StartupAbortedError(localD1MigrationAbortMessage)
					: error,
			);
		});

		child.once('close', (code: number | null, closeSignal: NodeJS.Signals | null) => {
			if (settled) return;
			settled = true;
			cleanupAbortListener();
			const stdout = Buffer.concat(stdoutChunks).toString('utf8');
			const stderr = Buffer.concat(stderrChunks).toString('utf8');
			if (aborted) {
				reject(new StartupAbortedError(localD1MigrationAbortMessage));
				return;
			}
			if (maxBufferExceeded) {
				reject(new Error('Local D1 migration output exceeded maxBuffer'));
				return;
			}
			if (code === 0) {
				resolve({ stdout, stderr });
				return;
			}
			reject(
				new Error(
					`Local D1 migration failed (code=${String(code)}, signal=${String(closeSignal)}): ${stderr || stdout}`,
				),
			);
		});

		if (props.signal !== undefined) {
			if (props.signal.aborted) onAbort();
			else props.signal.addEventListener('abort', onAbort, { once: true });
		}
	});
}

export async function runLiveLocalSignInMigrations(props: {
	readonly repositoryRoot: string;
	readonly runtimeDirectory: string;
	readonly configPath: string;
	readonly persistRoot: string;
	readonly signal?: AbortSignal;
	readonly migrationCommandOverride?: MigrationCommandOverride;
	readonly onProcessSpawned?: (pid: number) => void;
}): Promise<string> {
	if (props.signal?.aborted) throw new StartupAbortedError(localD1MigrationAbortMessage);
	const commandFile = props.migrationCommandOverride?.file ?? process.execPath;
	const commandArgs = props.migrationCommandOverride?.args ?? [
		path.join(
			props.repositoryRoot,
			'packages/sign-in-test-support/node_modules/wrangler/bin/wrangler.js',
		),
		'd1',
		'migrations',
		'apply',
		'DB',
		'--local',
		'--persist-to',
		props.persistRoot,
		'--config',
		props.configPath,
	];
	try {
		const result = await runMigrationChild({
			file: commandFile,
			args: commandArgs,
			cwd: props.repositoryRoot,
			signal: props.signal,
			onProcessSpawned: props.onProcessSpawned,
		});
		await writeFile(
			path.join(props.runtimeDirectory, 'migration-apply.log'),
			`${result.stdout}${result.stderr}\nEXIT_CODE=0\n`,
			{ mode: 0o600 },
		);
	} catch (error) {
		if (!(error instanceof StartupAbortedError)) {
			await writeFile(
				path.join(props.runtimeDirectory, 'migration-apply-error.log'),
				String(error),
				{ mode: 0o600 },
			);
		}
		throw error;
	}
	// Pinned Wrangler's getLocalPersistencePath/executeLocally append v3; Miniflare's
	// resourcePersistencePath is that parent and it appends d1. Both use this exact file.
	return path.join(props.persistRoot, 'v3');
}
