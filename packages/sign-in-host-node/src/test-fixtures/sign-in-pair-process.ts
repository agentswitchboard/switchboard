import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface ProcessExit {
	readonly code: number | null;
	readonly signal: NodeJS.Signals | null;
}

interface PairProcess {
	readonly pid: number | undefined;
	readonly waitForLine: (prefix: string) => Promise<string>;
	readonly stop: (signal?: 'SIGTERM' | 'SIGINT') => Promise<ProcessExit>;
	readonly stderrLines: readonly string[];
	readonly stdoutLines: readonly string[];
}

export function startPairProcess(
	executable: string,
	args: readonly string[],
	env: NodeJS.ProcessEnv = process.env,
): PairProcess {
	return startObservedPairProcess(executable, args, { env, detached: false });
}

export function startPairProcessGroup(executable: string, args: readonly string[]): PairProcess {
	return startObservedPairProcess(executable, args, { env: process.env, detached: true });
}

function startObservedPairProcess(
	executable: string,
	args: readonly string[],
	options: { readonly env: NodeJS.ProcessEnv; readonly detached: boolean },
): PairProcess {
	const child = spawn(executable, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
	const lines: string[] = [];
	const errors: string[] = [];
	const stdout = createInterface({ input: child.stdout });
	const stderr = createInterface({ input: child.stderr });
	stdout.on('line', (line: string): void => {
		lines.push(line);
	});
	// Drain warnings without including subprocess contents in errors or test receipts.
	stderr.on('line', (line: string): void => {
		errors.push(line);
	});
	const ended = new Promise<ProcessExit>((resolve, reject): void => {
		child.once('close', (code, signal): void => resolve({ code, signal }));
		child.once('error', reject);
	});
	void ended.catch((): void => undefined);

	return {
		pid: child.pid,
		stderrLines: errors,
		stdoutLines: lines,
		waitForLine(prefix): Promise<string> {
			const existing = lines.find((line) => line.startsWith(prefix));
			if (existing !== undefined) return Promise.resolve(existing);
			return new Promise<string>((resolve, reject): void => {
				const deadline = AbortSignal.timeout(10_000);
				function cleanup(): void {
					stdout.off('line', acceptLine);
					deadline.removeEventListener('abort', onTimeout);
				}
				function onTimeout(): void {
					cleanup();
					reject(new Error(`Timed out waiting for ${prefix}`));
				}
				function acceptLine(line: string): void {
					if (!line.startsWith(prefix)) return;
					cleanup();
					resolve(line);
				}
				stdout.on('line', acceptLine);
				deadline.addEventListener('abort', onTimeout, { once: true });
				void ended.then(
					({ code, signal }): void => {
						cleanup();
						reject(new Error(`Process exited (${code ?? signal}) while waiting for ${prefix}`));
					},
					(error: unknown): void => {
						cleanup();
						reject(error);
					},
				);
			});
		},
		async stop(signal = 'SIGTERM'): Promise<ProcessExit> {
			const deadline = AbortSignal.timeout(options.detached ? 35_000 : 5_000);
			function forceStop(): void {
				child.kill('SIGKILL');
			}
			deadline.addEventListener('abort', forceStop, { once: true });
			try {
				if (
					options.detached &&
					signal === 'SIGINT' &&
					child.pid !== undefined &&
					child.exitCode === null &&
					child.signalCode === null
				) {
					try {
						process.kill(-child.pid, signal);
					} catch (error) {
						if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
					}
				} else {
					child.kill(signal);
				}
				return await ended;
			} finally {
				deadline.removeEventListener('abort', forceStop);
			}
		},
	};
}

export const signInRunnerExecutable = new URL(
	'../../dist/cli/sign-in-host-node.js',
	import.meta.url,
);
