/**
 * Runs one Bombadil exploration of one surface against its own disposable loopback target, then
 * reads what happened: Bombadil's exit status and ending line, the trace states through
 * `bombadil trace --json`, and the target's request log. Every server it starts is closed in
 * `finally`. Traces, logs and reach logs stay in the caller's private evidence directory.
 */
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startAdminSurfacesServer } from '#sign-in-test-support/bombadil/admin-surfaces-server';
import { startApprovalsSurfaceServer } from '#sign-in-test-support/bombadil/approvals-surface-server';
import {
	classifyBombadilEnding,
	explorationViewports,
	type ExplorationViewportProfile,
	findReachLogProblems,
	judgeExplorationRun,
	parseBombadilTraceJson,
	summarizeBombadilTrace,
	surfaceExplorationContracts,
	type BombadilEnding,
	type ExplorationRunPurpose,
	type ExplorationSurfaceName,
	type ExplorationVerdict,
	type LoopbackRequestRecord,
	type ReachLogFinding,
	type TraceSummary,
} from '#sign-in-test-support/bombadil/exploration-evidence';
import { startSignInSurfaceProxy } from '#sign-in-test-support/bombadil/sign-in-surface-proxy';

export const pinnedBombadilVersion = '0.8.1';
export const explorationViewport = explorationViewports.desktop;

const bombadilDirectory = fileURLToPath(
	new URL('../../node_modules/@antithesishq/bombadil/', import.meta.url),
);
const specDirectory = fileURLToPath(new URL('.', import.meta.url));

const bombadilBinaries: Readonly<Record<string, string>> = {
	'linux-x64': 'bombadil-linux-x64',
	'linux-arm64': 'bombadil-linux-arm64',
	'darwin-arm64': 'bombadil-darwin-arm64',
};

/** The platform binary the npm package ships; unsupported platforms are refused by name. */
export function bombadilBinaryPath(): string {
	const key = `${platform()}-${arch()}`;
	const binary = bombadilBinaries[key];
	if (binary === undefined)
		throw new Error(`Bombadil ${pinnedBombadilVersion} has no ${key} binary`);
	return path.join(bombadilDirectory, 'binaries', binary);
}

interface ProcessResult {
	readonly exitCode: number | null;
	readonly signal: NodeJS.Signals | null;
	readonly stdout: string;
	readonly stderr: string;
	/** stdout and stderr interleaved in arrival order, as a person watching the run saw them. */
	readonly output: string;
}

function runProcess(command: string, args: readonly string[]): Promise<ProcessResult> {
	return new Promise((resolveRun, rejectRun) => {
		const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];
		const chunks: Buffer[] = [];
		child.stdout.on('data', (chunk: Buffer) => {
			stdoutChunks.push(chunk);
			chunks.push(chunk);
		});
		child.stderr.on('data', (chunk: Buffer) => {
			stderrChunks.push(chunk);
			chunks.push(chunk);
		});
		child.once('error', rejectRun);
		child.once('close', (exitCode, signal) => {
			resolveRun({
				exitCode,
				signal,
				stdout: Buffer.concat(stdoutChunks).toString('utf8'),
				stderr: Buffer.concat(stderrChunks).toString('utf8'),
				output: Buffer.concat(chunks).toString('utf8'),
			});
		});
	});
}

/** The loopback page a surface's exploration starts on, and how to read and stop its server. */
interface ExplorationTarget {
	readonly startUrl: string;
	readonly origin: string;
	readonly requests: () => readonly LoopbackRequestRecord[];
	/** Fixture surfaces answer every request they serve; the real harness keeps its own statuses. */
	readonly judgeStatuses: boolean;
	readonly close: () => Promise<void>;
}

export type SignInHarnessHost = 'cloudflare' | 'node';

async function startExplorationTarget(props: {
	readonly surface: ExplorationSurfaceName;
	readonly purpose: ExplorationRunPurpose;
	readonly host: SignInHarnessHost;
}): Promise<ExplorationTarget> {
	const faultQuery =
		props.purpose.kind === 'known-wrong'
			? `?fault=${encodeURIComponent(props.purpose.fault.name)}`
			: '';
	switch (props.surface) {
		case 'sign-in': {
			const proxy = await startSignInSurfaceProxy({ host: props.host });
			return {
				startUrl: `${proxy.origin}/sign-in`,
				origin: proxy.origin,
				requests: proxy.requests,
				judgeStatuses: false,
				close: proxy.close,
			};
		}
		case 'approvals': {
			const server = await startApprovalsSurfaceServer();
			return {
				startUrl: `${server.origin}/${faultQuery}`,
				origin: server.origin,
				requests: server.requests,
				judgeStatuses: true,
				close: server.close,
			};
		}
		case 'admin': {
			const server = await startAdminSurfacesServer();
			return {
				startUrl: `${server.origin}/${faultQuery}`,
				origin: server.origin,
				requests: server.requests,
				judgeStatuses: true,
				close: server.close,
			};
		}
		default:
			return props.surface satisfies never;
	}
}

export interface ExplorationRunRecord {
	readonly viewportProfile: ExplorationViewportProfile;
	readonly viewport: (typeof explorationViewports)[ExplorationViewportProfile];
	readonly surface: ExplorationSurfaceName;
	readonly purpose: 'green' | 'known-wrong';
	readonly fault: string | null;
	/** The command, with the target's random loopback port as it ran. */
	readonly command: readonly string[];
	readonly bombadilVersion: string;
	readonly exitCode: number | null;
	readonly signal: string | null;
	readonly ending: BombadilEnding;
	readonly trace: TraceSummary;
	readonly reachLog: {
		readonly requests: number;
		readonly findings: readonly ReachLogFinding[];
	};
	readonly tracePath: string;
	readonly outputLogPath: string;
	readonly reachLogPath: string;
	readonly verdict: ExplorationVerdict;
}

export async function runSurfaceExploration(props: {
	readonly surface: ExplorationSurfaceName;
	readonly purpose: ExplorationRunPurpose;
	readonly viewportProfile?: ExplorationViewportProfile;
	readonly timeLimitSeconds: number;
	readonly evidenceDir: string;
	readonly host: SignInHarnessHost;
}): Promise<ExplorationRunRecord> {
	const contract = surfaceExplorationContracts[props.surface];
	const viewportProfile = props.viewportProfile ?? 'desktop';
	const viewport = explorationViewports[viewportProfile];
	const runName = `${props.surface}-${viewportProfile}-${props.purpose.kind}`;
	const tracePath = path.join(props.evidenceDir, `${runName}.bombadil-trace`);
	const outputLogPath = path.join(props.evidenceDir, `${runName}.log`);
	const reachLogPath = path.join(props.evidenceDir, `${runName}.reach-log.json`);
	const binary = bombadilBinaryPath();
	const target = await startExplorationTarget(props);
	try {
		const command = [
			'browser',
			'test',
			'--headless',
			'--time-limit',
			`${String(props.timeLimitSeconds)}s`,
			'--exit-on-violation',
			'--width',
			String(viewport.width),
			'--height',
			String(viewport.height),
			'--output-path',
			tracePath,
			'--output-path-overwrite',
			target.startUrl,
			path.join(specDirectory, contract.specFileName),
		] as const;
		const run = await runProcess(binary, command);
		await writeFile(outputLogPath, run.output, { mode: 0o600 });
		const traceRead = await runProcess(binary, ['trace', '--json', tracePath]);
		if (traceRead.exitCode !== 0) {
			const stderr = traceRead.stderr.trim();
			throw new Error(
				`bombadil trace --json exited ${String(traceRead.exitCode)} for ${runName}${stderr.length > 0 ? `: ${stderr}` : ''}`,
			);
		}
		// The JSONL is on stdout; Bombadil's diagnostics go to stderr and are not trace lines.
		const trace = summarizeBombadilTrace(parseBombadilTraceJson(traceRead.stdout), target.origin);
		const requests = target.requests();
		await writeFile(reachLogPath, `${JSON.stringify(requests, null, '\t')}\n`, { mode: 0o600 });
		const reachFindings = findReachLogProblems({
			requests,
			loopbackOrigin: target.origin,
			judgeStatuses: target.judgeStatuses,
		});
		const ending = classifyBombadilEnding(run.output);
		return {
			surface: props.surface,
			viewport,
			viewportProfile,
			purpose: props.purpose.kind,
			fault: props.purpose.kind === 'known-wrong' ? props.purpose.fault.name : null,
			command: ['bombadil', ...command],
			bombadilVersion: pinnedBombadilVersion,
			exitCode: run.exitCode,
			signal: run.signal,
			ending,
			trace,
			reachLog: { requests: requests.length, findings: reachFindings },
			tracePath,
			outputLogPath,
			reachLogPath,
			verdict: judgeExplorationRun({
				contract,
				purpose: props.purpose,
				exitCode: run.exitCode,
				ending,
				trace,
				reachFindings,
			}),
		};
	} finally {
		await target.close();
	}
}
