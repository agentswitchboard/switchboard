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

type ChildExit =
	| { readonly kind: 'exit'; readonly code: number | null; readonly signal: NodeJS.Signals | null }
	| { readonly kind: 'error' };

export function startPairChild(service: PairService): PairChild {
	const child = spawn(service.program, service.args, {
		cwd: service.workingDirectory,
		stdio: 'inherit',
		detached: true,
	});
	let ended = false;
	const exit = new Promise<ChildExit>((resolve) => {
		const markExited = (outcome: ChildExit): void => {
			ended = true;
			resolve(outcome);
		};
		child.once('error', () => markExited({ kind: 'error' }));
		child.once('exit', (code, signal) => markExited({ kind: 'exit', code, signal }));
	});
	return {
		pid: child.pid,
		finished: exit.then(() => undefined),
		exited: () => ended,
		async stop(): Promise<void> {
			if (!ended && child.pid !== undefined) child.kill('SIGTERM');
			const deadline = Promise.withResolvers<'timed-out'>();
			const timer = setTimeout(() => deadline.resolve('timed-out'), 15_000);
			try {
				const result = await Promise.race([exit, deadline.promise]);
				if (result === 'timed-out') {
					child.kill('SIGKILL');
					throw new Error(
						`${service.label} did not exit within 15 seconds of SIGTERM. Sent SIGKILL.`,
					);
				}
				if (result.kind === 'error')
					throw new Error(`${service.label} could not be started or signaled.`);
				if (result.code !== 0)
					throw new Error(
						`${service.label} exited with ${result.signal ?? `code ${result.code}`}.`,
					);
			} finally {
				clearTimeout(timer);
			}
		},
	};
}
