import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface ProcessExit {
	readonly code: number | null;
	readonly signal: NodeJS.Signals | null;
}

interface PairProcess {
	readonly waitForLine: (prefix: string) => Promise<string>;
	readonly stop: (signal?: 'SIGTERM' | 'SIGINT') => Promise<ProcessExit>;
}

export function startPairProcess(
	executable: string,
	args: readonly string[],
	env: NodeJS.ProcessEnv = process.env,
): PairProcess {
	const child = spawn(executable, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
	const lines: string[] = [];
	const stdout = createInterface({ input: child.stdout });
	stdout.on('line', (line: string): void => {
		lines.push(line);
	});
	// Drain warnings without including subprocess contents in errors or test receipts.
	child.stderr.resume();
	const ended = new Promise<ProcessExit>((resolve, reject): void => {
		child.once('close', (code, signal): void => resolve({ code, signal }));
		child.once('error', reject);
	});
	void ended.catch((): void => undefined);

	return {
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
			const deadline = AbortSignal.timeout(5_000);
			function forceStop(): void {
				child.kill('SIGKILL');
			}
			deadline.addEventListener('abort', forceStop, { once: true });
			child.kill(signal);
			try {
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
