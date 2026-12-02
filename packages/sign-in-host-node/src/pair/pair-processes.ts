import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import type { RunPairCommand } from '#sign-in-host-node/pair/pair-commands';
import { hasFileError } from '#sign-in-host-node/pair/pair-files';
import type { PairService } from '#sign-in-host-node/pair/pair-launch-agents';

export async function listenerPids(run: RunPairCommand, port: number): Promise<readonly number[]> {
	const result = await run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp']);
	if (result.kind === 'returned') {
		if (result.code === 1 && result.stdout === '' && result.stderr === '') return [];
		if (result.code === 0)
			return [
				...new Set(
					[...result.stdout.matchAll(/^p([1-9]\d*)$/gmu)].map((match) => Number(match[1])),
				),
			];
	}
	throw new Error(`Could not inspect TCP listeners on port ${port}.`);
}

export async function socketExists(path: string): Promise<boolean> {
	try {
		return (await lstat(path)).isSocket();
	} catch (error) {
		if (hasFileError(error, 'ENOENT')) return false;
		throw error;
	}
}

export async function waitForService(props: {
	readonly ready: () => Promise<boolean>;
	readonly label: string;
	readonly signal: AbortSignal;
}): Promise<void> {
	const deadline = performance.now() + 20_000;
	do {
		props.signal.throwIfAborted();
		if (await props.ready()) return;
		await delay(100, undefined, { signal: props.signal });
	} while (performance.now() < deadline);
	throw new Error(`Timed out waiting for ${props.label}.`);
}

export interface PairChild {
	readonly pid: number | undefined;
	readonly finished: Promise<void>;
	readonly exited: () => boolean;
	readonly stop: () => Promise<void>;
}

export function startPairChild(service: PairService): PairChild {
	const child = spawn(service.program, service.args, {
		cwd: service.workingDirectory,
		stdio: 'inherit',
	});
	let ended = false;
	const finished = new Promise<void>((resolve) => {
		const markExited = (): void => {
			ended = true;
			resolve();
		};
		child.once('error', markExited);
		child.once('exit', markExited);
	});
	return {
		pid: child.pid,
		finished,
		exited: () => ended,
		async stop(): Promise<void> {
			if (ended || child.pid === undefined) return;
			child.kill('SIGTERM');
			const timeout = setTimeout(() => {
				if (!ended) child.kill('SIGKILL');
			}, 5000);
			try {
				await finished;
			} finally {
				clearTimeout(timeout);
			}
		},
	};
}
