/** Proves the one-command self-hosted Switchboard pair lifecycle on macOS (DEL-08 / R5, R9, V5). Use --help.
 * Input: --config <pair.jsonc> --central-bin <codex-router> --evidence-dir <dir> [--secrets-file <0600-json>] [--machine <host>] [--https-sign-in <port>] [--https-central <port>] [--pair-cli <path>].
 * Run from the repository root: pnpm exec tsx scripts/verify-auth/self-hosted-pair.ts --config <path> --central-bin <path> --evidence-dir <dir>
 * Records production Router PIDs, start times, reserved-port listeners and ~/.codex-router* metadata before/after; runs init, start, status, health, stop (and optional remote health --machine); asserts documented exit codes, JSON contracts and Router immutability; writes private evidence; stops only what it started.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { chmod, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { z } from 'zod';

import { runCommand, type CommandResult } from './verification-command';

const execFileAsync = promisify(execFile);

export const ROUTER_RESERVED_PORTS: readonly number[] = [18787, 19741, 19742, 28741, 43127];

const expectedLocalHealthChecks = [
	'fleet-login',
	'jwks',
	'machine-link',
	'web-link',
	'rp-id',
] as const;
const expectedRemoteHealthChecks = ['fleet-login', 'jwks', 'machine-link', 'web-link'] as const;

export interface RouterProcessEntry {
	readonly pid: number;
	readonly ppid: number;
	readonly user: string;
	readonly lstart: string;
	readonly command: string;
}

export interface PortListenerEntry {
	readonly port: number;
	readonly pids: readonly number[];
}

export interface RouterFolderEntry {
	readonly name: string;
	readonly kind: 'directory' | 'symlink' | 'file' | 'other';
	readonly ino: number;
	readonly mode: number;
	readonly uid: number;
	readonly gid: number;
	readonly mtimeMs: number;
}

export interface RouterSnapshot {
	readonly capturedAt: string;
	readonly processes: readonly RouterProcessEntry[];
	readonly listeners: readonly PortListenerEntry[];
	readonly folders: readonly RouterFolderEntry[];
}

const pairConfigSchema = z.looseObject({
	name: z.string().min(1),
	root: z.string().min(1).optional(),
	centralBinary: z.string().min(1),
	ports: z
		.object({
			signIn: z.number().int().min(1).max(65535).optional(),
			central: z.number().int().min(1).max(65535).optional(),
			httpsSignIn: z.number().int().min(1).max(65535).optional(),
			httpsCentral: z.number().int().min(1).max(65535).optional(),
		})
		.optional(),
});

const pairSecretsInputSchema = z.object({
	turnstileSecretKey: z.string().min(1),
	google: z.object({ clientSecret: z.string().min(1) }),
	github: z.object({ clientSecret: z.string().min(1) }),
});

const initializedSecretsSchema = z.object({
	secret: z.string().min(1),
	turnstileSecretKey: z.string(),
	google: z.object({ clientSecret: z.string() }),
	github: z.object({ clientSecret: z.string() }),
});

export const pairStatusOutputSchema = z.object({
	jobs: z.array(
		z.discriminatedUnion('kind', [
			z.object({
				kind: z.literal('loaded'),
				label: z.string().min(1),
				pid: z.number().int().positive().nullable(),
				lastExitStatus: z.string().nullable(),
				owned: z.boolean(),
			}),
			z.object({
				kind: z.literal('unloaded'),
				label: z.string().min(1),
			}),
		]),
	),
	listeners: z.array(
		z.object({
			port: z.number().int().min(1).max(65535),
			pids: z.array(z.number().int().positive()),
		}),
	),
	https: z.array(
		z.discriminatedUnion('kind', [
			z.object({
				kind: z.literal('own'),
				port: z.number().int().min(1).max(65535),
				target: z.string().min(1),
			}),
			z.object({
				kind: z.literal('unmapped'),
				port: z.number().int().min(1).max(65535),
			}),
			z.object({
				kind: z.literal('foreign'),
				port: z.number().int().min(1).max(65535),
				targets: z.array(z.string()),
			}),
			z.object({
				kind: z.literal('unavailable'),
				port: z.number().int().min(1).max(65535),
			}),
		]),
	),
	rpId: z.string().min(1).nullable(),
	configHashes: z.object({
		central: z.string().regex(/^[0-9a-f]{64}$/u),
		signIn: z.string().regex(/^[0-9a-f]{64}$/u),
	}),
});

export type PairStatusOutput = z.infer<typeof pairStatusOutputSchema>;

export const pairHealthOutputSchema = z.object({
	checks: z.array(
		z.discriminatedUnion('kind', [
			z.object({ check: z.string().min(1), kind: z.literal('passed') }),
			z.object({ check: z.string().min(1), kind: z.literal('failed'), detail: z.string() }),
		]),
	),
});

export type PairHealthOutput = z.infer<typeof pairHealthOutputSchema>;

export interface ExpectedPairTopology {
	readonly name: string;
	readonly signInPort: number;
	readonly centralPort: number;
	readonly httpsSignInPort: number;
	readonly httpsCentralPort: number;
	readonly expectedConfigHashes?: {
		readonly central: string;
		readonly signIn: string;
	};
}

export interface StepRecord {
	readonly step: string;
	readonly exitCode: number | null;
	readonly signal: NodeJS.Signals | null;
	readonly passed: boolean;
	readonly detail: string;
	readonly stdoutFile?: string;
	readonly stderrFile?: string;
}

const helpText = `Verify Switchboard sign-in: self-hosted pair, one command (DEL-08 / R5, R9, V5).
Success: init (idempotent), start, status, health, and stop exit 0 with owned LaunchAgents, matching loopback listeners, owned Tailscale Serve mappings, pinned passkey RP ID, all 5 local health checks passing, clean stop returning unloaded/unmapped state, optional remote health --machine passing all 4 public checks, and the production Router completely unchanged.

Usage:
  pnpm exec tsx scripts/verify-auth/self-hosted-pair.ts \\
    --config <path/to/pair.jsonc> \\
    --central-bin <path/to/codex-router> \\
    --evidence-dir <private/evidence/dir> \\
    [--secrets-file <private-0600-secrets.json>] \\
    [--machine <second-pair.tailnet.ts.net> [--https-sign-in <port>] [--https-central <port>]] \\
    [--pair-cli <path/to/switchboard-pair.js>]

Inputs and contract:
  --config        Private pair.jsonc (never mutated). Expected outcomes follow packages/sign-in-host-node/README.md.
  --central-bin   codex-router binary verified to exit 0 for "central serve --help". If different from pair.jsonc,
                  a private 0600 effective-pair.json is written inside --evidence-dir.
  --evidence-dir  Private (0700) output directory for step logs, Router snapshots, and report.json. Must not overwrite
                  an existing report. Evidence survives cleanup.
  --secrets-file  Optional private 0600 JSON with turnstileSecretKey, google.clientSecret and github.clientSecret.
                  Merged into <root>/config/sign-in.secrets.json after init while keeping init's generated auth secret
                  and mode 0600. Never written to logs or stdout.
  --machine       Optional second-pair DNS name for read-only "health --json --machine <host>" (4 remote checks).
  --pair-cli      Optional built switchboard-pair.js (default: packages/sign-in-host-node/dist/cli/switchboard-pair.js).

Safety and cleanup:
  - Captures production Router processes (PIDs, PPIDs, users, start times, commands), reserved-port listeners
    (18787, 19741, 19742, 28741, 43127) and ~/.codex-router* folder stats before start and after stop, failing on drift.
  - Refuses to start if either LaunchAgent for the configured pair is already loaded.
  - Stops ONLY the pair started by this run (including on failure during status/health). Never touches production Router
    or pre-existing pairs.
`;

/** Strips JSONC comments and trailing commas while preserving quoted string contents. */
export function stripJsonc(raw: string): string {
	let withoutComments = '';
	let inString = false;
	let escaped = false;
	let index = 0;
	while (index < raw.length) {
		const current = raw[index] ?? '';
		const next = raw[index + 1] ?? '';
		if (inString) {
			withoutComments += current;
			if (escaped) {
				escaped = false;
			} else if (current === '\\') {
				escaped = true;
			} else if (current === '"') {
				inString = false;
			}
			index += 1;
			continue;
		}
		if (current === '"') {
			inString = true;
			withoutComments += current;
			index += 1;
			continue;
		}
		if (current === '/' && next === '/') {
			index += 2;
			while (index < raw.length && raw[index] !== '\n') index += 1;
			continue;
		}
		if (current === '/' && next === '*') {
			index += 2;
			while (index < raw.length && !(raw[index] === '*' && raw[index + 1] === '/')) index += 1;
			index += 2;
			continue;
		}
		withoutComments += current;
		index += 1;
	}
	// Strip trailing commas outside strings.
	let normalized = '';
	inString = false;
	escaped = false;
	for (let pos = 0; pos < withoutComments.length; pos += 1) {
		const ch = withoutComments[pos] ?? '';
		if (inString) {
			normalized += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === '\\') {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			normalized += ch;
			continue;
		}
		if (ch === ',') {
			let lookahead = pos + 1;
			while (lookahead < withoutComments.length && /\s/u.test(withoutComments[lookahead] ?? '')) {
				lookahead += 1;
			}
			const nextToken = withoutComments[lookahead];
			if (nextToken === '}' || nextToken === ']') continue;
		}
		normalized += ch;
	}
	return normalized;
}

const jsonObjectSchema = z.record(z.string(), z.unknown());

export function parseJsoncObject(raw: string): Record<string, unknown> {
	return jsonObjectSchema.parse(JSON.parse(stripJsonc(raw)));
}

/** Parses macOS `ps -ww -axo pid=,ppid=,user=,lstart=,command=` lines for codex-router processes outside pairRoot. */
export function parseRouterProcesses(
	psOutput: string,
	pairRoot: string,
): readonly RouterProcessEntry[] {
	const entries: RouterProcessEntry[] = [];
	const linePattern =
		/^\s*(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+(?:[A-Z][a-z]{2}\s+\d+|\d+\s+[A-Z][a-z]{2})\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/u;
	for (const line of psOutput.split('\n')) {
		const match = linePattern.exec(line);
		if (match === null) continue;
		const [, pidText, ppidText, user, lstart, command] = match;
		if (
			pidText === undefined ||
			ppidText === undefined ||
			user === undefined ||
			lstart === undefined ||
			command === undefined
		) {
			continue;
		}
		const trimmedCommand = command.trim();
		const executable = trimmedCommand.split(/\s+/u)[0] ?? '';
		if (path.basename(executable) !== 'codex-router') continue;
		if (trimmedCommand.includes(pairRoot)) continue;
		entries.push({
			pid: Number(pidText),
			ppid: Number(ppidText),
			user,
			lstart: lstart.replace(/\s+/gu, ' ').trim(),
			command: trimmedCommand,
		});
	}
	return entries.toSorted((left, right) => left.pid - right.pid);
}

/** Returns human-readable differences between two production Router snapshots; empty array means unchanged. */
export function diffRouterSnapshots(
	before: RouterSnapshot,
	after: RouterSnapshot,
): readonly string[] {
	const diffs: string[] = [];

	const beforeProcs = new Map(before.processes.map((entry) => [entry.pid, entry]));
	const afterProcs = new Map(after.processes.map((entry) => [entry.pid, entry]));
	for (const [pid, prev] of beforeProcs) {
		const next = afterProcs.get(pid);
		if (next === undefined) {
			diffs.push(`Router process exited or disappeared: PID ${pid} (${prev.command})`);
			continue;
		}
		if (
			prev.ppid !== next.ppid ||
			prev.user !== next.user ||
			prev.lstart !== next.lstart ||
			prev.command !== next.command
		) {
			diffs.push(
				`Router process changed for PID ${pid}: before=(ppid=${prev.ppid}, lstart=${prev.lstart}) after=(ppid=${next.ppid}, lstart=${next.lstart})`,
			);
		}
	}
	for (const [pid, next] of afterProcs) {
		if (!beforeProcs.has(pid)) {
			diffs.push(`Unexpected new Router process appeared: PID ${pid} (${next.command})`);
		}
	}

	const beforeListeners = new Map(before.listeners.map((entry) => [entry.port, entry.pids]));
	const afterListeners = new Map(after.listeners.map((entry) => [entry.port, entry.pids]));
	const allPorts = [...new Set([...beforeListeners.keys(), ...afterListeners.keys()])].toSorted(
		(left, right) => left - right,
	);
	for (const port of allPorts) {
		const prev = beforeListeners.get(port) ?? [];
		const next = afterListeners.get(port) ?? [];
		if (prev.length !== next.length || prev.some((pid, index) => pid !== next[index])) {
			diffs.push(
				`Reserved port ${port} listeners changed: before=[${prev.join(',')}] after=[${next.join(',')}]`,
			);
		}
	}

	const beforeFolders = new Map(before.folders.map((entry) => [entry.name, entry]));
	const afterFolders = new Map(after.folders.map((entry) => [entry.name, entry]));
	for (const [name, prev] of beforeFolders) {
		const next = afterFolders.get(name);
		if (next === undefined) {
			diffs.push(`Router folder removed: ${name}`);
			continue;
		}
		if (
			prev.kind !== next.kind ||
			prev.ino !== next.ino ||
			prev.mode !== next.mode ||
			prev.uid !== next.uid ||
			prev.gid !== next.gid ||
			prev.mtimeMs !== next.mtimeMs
		) {
			diffs.push(
				`Router folder metadata changed for ${name}: before=(ino=${prev.ino}, mode=${prev.mode.toString(8)}, mtime=${prev.mtimeMs}) after=(ino=${next.ino}, mode=${next.mode.toString(8)}, mtime=${next.mtimeMs})`,
			);
		}
	}
	for (const name of afterFolders.keys()) {
		if (!beforeFolders.has(name)) {
			diffs.push(`Unexpected Router folder appeared: ${name}`);
		}
	}

	return diffs;
}

/** Validates running `switchboard-pair status --json` output against documented DEL-08 / README contracts. */
export function validateRunningStatus(
	status: PairStatusOutput,
	topology: ExpectedPairTopology,
): readonly string[] {
	const problems: string[] = [];
	const centralLabel = `dev.switchboard.pair.${topology.name}.central`;
	const signInLabel = `dev.switchboard.pair.${topology.name}.signin`;
	const expectedJobs: readonly { readonly label: string; readonly port: number }[] = [
		{ label: centralLabel, port: topology.centralPort },
		{ label: signInLabel, port: topology.signInPort },
	];

	if (status.jobs.length !== 2) {
		problems.push(`Expected 2 LaunchAgent jobs, got ${status.jobs.length}.`);
	}
	for (const expected of expectedJobs) {
		const job = status.jobs.find((entry) => entry.label === expected.label);
		if (job === undefined) {
			problems.push(`Missing LaunchAgent status entry for ${expected.label}.`);
			continue;
		}
		if (job.kind !== 'loaded') {
			problems.push(`Expected ${expected.label} to be loaded, got ${job.kind}.`);
			continue;
		}
		if (!job.owned) {
			problems.push(`Expected ${expected.label} to have owned=true.`);
		}
		if (job.pid === null) {
			problems.push(`Expected ${expected.label} to have a running PID.`);
			continue;
		}
		const listener = status.listeners.find((entry) => entry.port === expected.port);
		if (listener === undefined) {
			problems.push(`Missing listener report for port ${expected.port}.`);
		} else if (listener.pids.length !== 1 || listener.pids[0] !== job.pid) {
			problems.push(
				`Expected port ${expected.port} listener to be [${job.pid}], got [${listener.pids.join(',')}].`,
			);
		}
	}

	const expectedHttps: readonly { readonly port: number; readonly target: string }[] = [
		{ port: topology.httpsSignInPort, target: `http://127.0.0.1:${topology.signInPort}` },
		{ port: topology.httpsCentralPort, target: `http://127.0.0.1:${topology.centralPort}` },
	];
	for (const mapping of expectedHttps) {
		const observed = status.https.find((entry) => entry.port === mapping.port);
		if (observed === undefined) {
			problems.push(`Missing HTTPS mapping status for port ${mapping.port}.`);
		} else if (observed.kind !== 'own') {
			problems.push(`Expected HTTPS port ${mapping.port} to be own, got ${observed.kind}.`);
		} else if (observed.target !== mapping.target) {
			problems.push(
				`Expected HTTPS port ${mapping.port} target ${mapping.target}, got ${observed.target}.`,
			);
		}
	}

	if (status.rpId === null || status.rpId.length === 0) {
		problems.push('Expected a non-empty pinned passkey RP ID after first start.');
	}

	if (topology.expectedConfigHashes !== undefined) {
		if (status.configHashes.central !== topology.expectedConfigHashes.central) {
			problems.push('Central config hash in status does not match initialized config file.');
		}
		if (status.configHashes.signIn !== topology.expectedConfigHashes.signIn) {
			problems.push('Sign-in config hash in status does not match initialized config file.');
		}
	}

	return problems;
}

/** Validates stopped `switchboard-pair status --json` output against documented DEL-08 / README contracts. */
export function validateStoppedStatus(
	status: PairStatusOutput,
	topology: ExpectedPairTopology,
): readonly string[] {
	const problems: string[] = [];
	const expectedLabels = [
		`dev.switchboard.pair.${topology.name}.central`,
		`dev.switchboard.pair.${topology.name}.signin`,
	];
	for (const label of expectedLabels) {
		const job = status.jobs.find((entry) => entry.label === label);
		if (job === undefined) {
			problems.push(`Missing LaunchAgent status entry for ${label}.`);
		} else if (job.kind !== 'unloaded') {
			problems.push(`Expected ${label} to be unloaded after stop, got ${job.kind}.`);
		}
	}
	for (const port of [topology.centralPort, topology.signInPort]) {
		const listener = status.listeners.find((entry) => entry.port === port);
		if (listener === undefined) {
			problems.push(`Missing listener status for port ${port}.`);
		} else if (listener.pids.length > 0) {
			problems.push(
				`Expected no listener on port ${port} after stop, got [${listener.pids.join(',')}].`,
			);
		}
	}
	for (const port of [topology.httpsSignInPort, topology.httpsCentralPort]) {
		const mapping = status.https.find((entry) => entry.port === port);
		if (mapping === undefined) {
			problems.push(`Missing HTTPS mapping status for port ${port}.`);
		} else if (mapping.kind !== 'unmapped') {
			problems.push(`Expected HTTPS port ${port} to be unmapped after stop, got ${mapping.kind}.`);
		}
	}
	return problems;
}

/** Validates `switchboard-pair health --json` output for local (5 checks) or remote (4 checks) modes. */
export function validateHealthOutput(
	health: PairHealthOutput,
	mode: 'local' | 'remote',
): readonly string[] {
	const problems: string[] = [];
	const expectedChecks: readonly string[] =
		mode === 'local' ? expectedLocalHealthChecks : expectedRemoteHealthChecks;
	const byName = new Map(health.checks.map((entry) => [entry.check, entry]));
	if (health.checks.length !== expectedChecks.length) {
		problems.push(
			`Expected ${expectedChecks.length} ${mode} health checks, got ${health.checks.length}.`,
		);
	}
	for (const checkName of expectedChecks) {
		const entry = byName.get(checkName);
		if (entry === undefined) {
			problems.push(`Missing ${mode} health check "${checkName}".`);
		} else if (entry.kind !== 'passed') {
			problems.push(`Health check "${checkName}" failed: ${entry.detail}`);
		}
	}
	return problems;
}

/** Verifies that every required lifecycle step actually ran and passed, with no uncaught errors. */
export function evaluateJourneyOutcome(props: {
	readonly requiredSteps: readonly string[];
	readonly steps: readonly StepRecord[];
	readonly unexpectedError: string | null;
	readonly startedByScript: boolean;
	readonly stoppedSuccessfully: boolean;
	readonly cleanupStop: StepRecord | null;
	readonly routerDiffs: readonly string[];
}): readonly string[] {
	const failures: string[] = [];
	if (props.unexpectedError !== null) {
		failures.push(`Unexpected error: ${props.unexpectedError}`);
	}
	const byStep = new Map(props.steps.map((entry) => [entry.step, entry]));
	for (const required of props.requiredSteps) {
		const observed = byStep.get(required);
		if (observed === undefined) {
			failures.push(`Required step did not run: ${required}`);
		} else if (!observed.passed) {
			failures.push(`Step failed (${required}): ${observed.detail}`);
		}
	}
	for (const entry of props.steps) {
		if (!entry.passed && !props.requiredSteps.includes(entry.step)) {
			failures.push(`Step failed (${entry.step}): ${entry.detail}`);
		}
	}
	if (props.cleanupStop !== null && !props.cleanupStop.passed) {
		failures.push(`Cleanup stop failed: ${props.cleanupStop.detail}`);
	}
	if (props.startedByScript && !props.stoppedSuccessfully) {
		failures.push('Pair was started by this run but did not stop cleanly.');
	}
	for (const diff of props.routerDiffs) {
		failures.push(diff);
	}
	return failures;
}

function classifyFolderKind(stats: Stats): RouterFolderEntry['kind'] {
	if (stats.isSymbolicLink()) return 'symlink';
	if (stats.isDirectory()) return 'directory';
	if (stats.isFile()) return 'file';
	return 'other';
}

async function queryPortListeners(port: number): Promise<readonly number[]> {
	try {
		const { stdout } = await execFileAsync(
			'/usr/sbin/lsof',
			['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'],
			{ maxBuffer: 1024 * 1024 },
		);
		const pids = stdout
			.split('\n')
			.map((line) => line.trim())
			.filter((line) => /^\d+$/u.test(line))
			.map((line) => Number(line));
		return [...new Set(pids)].toSorted((left, right) => left - right);
	} catch (error: unknown) {
		// lsof exits 1 with empty stdout when no process is listening on the queried port.
		const code =
			typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
		const stdout =
			typeof error === 'object' && error !== null && 'stdout' in error ? error.stdout : '';
		if (code === 1 && typeof stdout === 'string' && stdout.trim() === '') return [];
		throw error;
	}
}

async function captureRouterSnapshot(homeDir: string, pairRoot: string): Promise<RouterSnapshot> {
	const [{ stdout: psOutput }, listeners, homeEntries] = await Promise.all([
		execFileAsync('ps', ['-ww', '-axo', 'pid=,ppid=,user=,lstart=,command='], {
			env: { ...process.env, LC_ALL: 'C' },
			maxBuffer: 16 * 1024 * 1024,
		}),
		Promise.all(
			ROUTER_RESERVED_PORTS.map(async (port): Promise<PortListenerEntry> => ({
				port,
				pids: await queryPortListeners(port),
			})),
		),
		readdir(homeDir),
	]);
	const routerFolderNames = homeEntries
		.filter((name) => name.startsWith('.codex-router'))
		.toSorted((left, right) => left.localeCompare(right));
	const folders = await Promise.all(
		routerFolderNames.map(async (name): Promise<RouterFolderEntry> => {
			const stats = await lstat(path.join(homeDir, name));
			return {
				name,
				kind: classifyFolderKind(stats),
				ino: stats.ino,
				mode: stats.mode & 0o7777,
				uid: stats.uid,
				gid: stats.gid,
				mtimeMs: stats.mtimeMs,
			};
		}),
	);
	return {
		capturedAt: new Date().toISOString(),
		processes: parseRouterProcesses(psOutput, pairRoot),
		listeners,
		folders,
	};
}

async function sha256File(filePath: string): Promise<string> {
	const bytes = await readFile(filePath);
	return createHash('sha256').update(bytes).digest('hex');
}

async function assertPrivateRegularFile(filePath: string, label: string): Promise<void> {
	const stats = await lstat(filePath);
	const uid = process.getuid?.();
	if (!stats.isFile() || stats.isSymbolicLink()) {
		throw new Error(`${label} must be a regular file (not a symlink).`);
	}
	if (uid !== undefined && stats.uid !== uid) {
		throw new Error(`${label} must be owned by the current user.`);
	}
	if ((stats.mode & 0o7777) !== 0o600) {
		throw new Error(`${label} must have mode 0600.`);
	}
}

async function populateSecretsFromFile(
	secretsInputPath: string,
	pairSecretsPath: string,
): Promise<void> {
	await assertPrivateRegularFile(secretsInputPath, '--secrets-file');
	await assertPrivateRegularFile(pairSecretsPath, 'pair sign-in.secrets.json');
	const incoming = pairSecretsInputSchema.parse(
		JSON.parse(await readFile(secretsInputPath, 'utf8')),
	);
	const existing = initializedSecretsSchema.parse(
		JSON.parse(await readFile(pairSecretsPath, 'utf8')),
	);
	const merged = {
		secret: existing.secret,
		turnstileSecretKey: incoming.turnstileSecretKey,
		google: { clientSecret: incoming.google.clientSecret },
		github: { clientSecret: incoming.github.clientSecret },
	};
	await writeFile(pairSecretsPath, `${JSON.stringify(merged, null, '\t')}\n`, { mode: 0o600 });
	await chmod(pairSecretsPath, 0o600);
}

async function writePrivateJson(filePath: string, value: unknown): Promise<void> {
	await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
	await chmod(filePath, 0o600);
}

function formatStepResult(
	step: string,
	result: CommandResult,
	expectedCode: number,
	extraProblems: readonly string[] = [],
): StepRecord {
	const problems: string[] = [];
	if (result.signal !== null) {
		problems.push(`terminated by signal ${result.signal}`);
	} else if (result.code !== expectedCode) {
		problems.push(`expected exit ${expectedCode}, got ${String(result.code)}`);
	}
	problems.push(...extraProblems);
	const stderrFile = result.stdoutFile.replace(/\.stdout\.log$/u, '.stderr.log');
	return {
		step,
		exitCode: result.code,
		signal: result.signal,
		passed: problems.length === 0,
		detail: problems.length === 0 ? 'ok' : problems.join('; '),
		stdoutFile: result.stdoutFile,
		stderrFile,
	};
}

interface ParsedCliOptions {
	readonly help: boolean;
	readonly configPath?: string;
	readonly centralBinPath?: string;
	readonly evidenceDir?: string;
	readonly secretsFilePath?: string;
	readonly machine?: string;
	readonly httpsSignIn?: string;
	readonly httpsCentral?: string;
	readonly pairCliPath?: string;
}

export function parseScriptArgs(argv: readonly string[]): ParsedCliOptions {
	let help = false;
	let configPath: string | undefined;
	let centralBinPath: string | undefined;
	let evidenceDir: string | undefined;
	let secretsFilePath: string | undefined;
	let machine: string | undefined;
	let httpsSignIn: string | undefined;
	let httpsCentral: string | undefined;
	let pairCliPath: string | undefined;

	const takeValue = (flag: string, index: number): string => {
		const value = argv[index + 1];
		if (value === undefined || value.startsWith('--')) {
			throw new Error(`Missing value for ${flag}.`);
		}
		return value;
	};

	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === undefined) continue;
		switch (arg) {
			case '--help':
			case '-h':
				help = true;
				break;
			case '--config':
				configPath = takeValue(arg, index);
				index += 1;
				break;
			case '--central-bin':
				centralBinPath = takeValue(arg, index);
				index += 1;
				break;
			case '--evidence-dir':
				evidenceDir = takeValue(arg, index);
				index += 1;
				break;
			case '--secrets-file':
				secretsFilePath = takeValue(arg, index);
				index += 1;
				break;
			case '--machine':
				machine = takeValue(arg, index);
				index += 1;
				break;
			case '--https-sign-in':
				httpsSignIn = takeValue(arg, index);
				index += 1;
				break;
			case '--https-central':
				httpsCentral = takeValue(arg, index);
				index += 1;
				break;
			case '--pair-cli':
				pairCliPath = takeValue(arg, index);
				index += 1;
				break;
			default:
				throw new Error(`Unknown argument: ${arg}`);
		}
	}

	return {
		help,
		configPath,
		centralBinPath,
		evidenceDir,
		secretsFilePath,
		machine,
		httpsSignIn,
		httpsCentral,
		pairCliPath,
	};
}

export async function runSelfHostedPairJourney(argv: readonly string[]): Promise<number> {
	let options: ParsedCliOptions;
	try {
		options = parseScriptArgs(argv);
	} catch (error: unknown) {
		process.stderr.write(`${error instanceof Error ? error.message : 'Invalid arguments.'}\n\n`);
		process.stderr.write(helpText);
		return 2;
	}
	if (options.help) {
		process.stdout.write(helpText);
		return 0;
	}
	if (
		options.configPath === undefined ||
		options.centralBinPath === undefined ||
		options.evidenceDir === undefined
	) {
		process.stderr.write(
			'Required options: --config <pair.jsonc> --central-bin <codex-router> --evidence-dir <dir>\n\n',
		);
		process.stderr.write(helpText);
		return 2;
	}
	if (
		options.machine === undefined &&
		(options.httpsSignIn !== undefined || options.httpsCentral !== undefined)
	) {
		process.stderr.write('--https-sign-in and --https-central require --machine.\n');
		return 2;
	}
	if (process.platform !== 'darwin') {
		process.stderr.write('This journey requires macOS (LaunchAgents + Tailscale Serve).\n');
		return 2;
	}

	const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
	const configPath = path.resolve(options.configPath);
	const centralBinPath = path.resolve(options.centralBinPath);
	const evidenceDir = path.resolve(options.evidenceDir);
	const pairCliPath = path.resolve(
		options.pairCliPath ??
			path.join(repoRoot, 'packages/sign-in-host-node/dist/cli/switchboard-pair.js'),
	);
	const homeDir = homedir();

	await mkdir(evidenceDir, { recursive: true, mode: 0o700 });
	await chmod(evidenceDir, 0o700);
	const reportPath = path.join(evidenceDir, 'report.json');
	const existingReport = await lstat(reportPath).catch(() => null);
	if (existingReport !== null) {
		process.stderr.write(
			`Refusing to overwrite existing evidence report: ${reportPath}. Choose a fresh --evidence-dir.\n`,
		);
		return 2;
	}

	const rawConfigObject = parseJsoncObject(await readFile(configPath, 'utf8'));
	const parsedConfig = pairConfigSchema.parse(rawConfigObject);
	const pairName = parsedConfig.name;
	const pairRoot = path.resolve(
		parsedConfig.root ?? path.join(homeDir, '.switchboard-pair', pairName),
	);
	const topology: ExpectedPairTopology = {
		name: pairName,
		signInPort: parsedConfig.ports?.signIn ?? 9200,
		centralPort: parsedConfig.ports?.central ?? 9300,
		httpsSignInPort: parsedConfig.ports?.httpsSignIn ?? 443,
		httpsCentralPort: parsedConfig.ports?.httpsCentral ?? 8443,
	};

	let effectiveConfigPath = configPath;
	if (path.resolve(parsedConfig.centralBinary) !== centralBinPath) {
		effectiveConfigPath = path.join(evidenceDir, 'effective-pair.json');
		await writePrivateJson(effectiveConfigPath, {
			...rawConfigObject,
			centralBinary: centralBinPath,
		});
	}

	const steps: StepRecord[] = [];
	const runPairStep = (stepName: string, args: readonly string[]): Promise<CommandResult> =>
		runCommand({
			executable: process.execPath,
			args: [pairCliPath, ...args],
			cwd: repoRoot,
			env: process.env,
			logPrefix: path.join(evidenceDir, stepName),
		});

	// Step 0: Verify pair CLI and central binary preflight.
	const pairCliStat = await lstat(pairCliPath).catch(() => null);
	if (pairCliStat === null || !pairCliStat.isFile()) {
		process.stderr.write(
			`Built switchboard-pair CLI not found at ${pairCliPath}. Build @agent-collaboration/sign-in-host-node first.\n`,
		);
		return 2;
	}
	const centralBinSha256 = await sha256File(centralBinPath);
	const centralHelpResult = await runCommand({
		executable: centralBinPath,
		args: ['central', 'serve', '--help'],
		cwd: repoRoot,
		env: process.env,
		logPrefix: path.join(evidenceDir, '00-central-help'),
	});
	const centralHelpStep = formatStepResult('00-central-help', centralHelpResult, 0);
	steps.push(centralHelpStep);
	if (!centralHelpStep.passed) {
		await writePrivateJson(reportPath, {
			passed: false,
			pairName,
			centralBinPath,
			centralBinSha256,
			steps,
		});
		process.stderr.write('Central binary preflight failed ("central serve --help").\n');
		return 1;
	}

	// Step 1: Capture production Router baseline (PIDs, start times, listeners, folders) and Serve status.
	const routerBaseline = await captureRouterSnapshot(homeDir, pairRoot);
	await writePrivateJson(path.join(evidenceDir, '01-router-baseline.json'), routerBaseline);
	await runCommand({
		executable: 'tailscale',
		args: ['serve', 'status', '--json'],
		cwd: repoRoot,
		env: process.env,
		logPrefix: path.join(evidenceDir, '01-serve-baseline'),
	});

	let startedByScript = false;
	let stoppedSuccessfully = false;
	let cleanupStopRecord: StepRecord | null = null;
	let routerPostcheck: RouterSnapshot | null = null;
	let routerDiffs: readonly string[] = [];
	let unexpectedError: string | null = null;

	const requiredSteps: readonly string[] = [
		'00-central-help',
		'02-init-first',
		'02-init-repeat',
		'02b-status-before-start',
		'03-start',
		'04-status',
		'05-health',
		'06-stop',
		'07-status-after-stop',
		...(options.machine !== undefined ? ['08-remote-health'] : []),
	];

	try {
		// Step 2: init (first run) + repeat init (idempotency check).
		const init1Result = await runPairStep('02-init-first', [
			'init',
			'--config',
			effectiveConfigPath,
		]);
		const init1Step = formatStepResult('02-init-first', init1Result, 0);
		steps.push(init1Step);
		if (!init1Step.passed) throw new Error('Initial init failed.');

		const centralConfigPath = path.join(pairRoot, 'config/central-serve.jsonc');
		const signInConfigPath = path.join(pairRoot, 'config/sign-in-host-node.jsonc');
		const idsPath = path.join(pairRoot, 'config/pair-ids.json');
		const secretsPath = path.join(pairRoot, 'config/sign-in.secrets.json');
		const hashesBeforeRepeat = {
			central: await sha256File(centralConfigPath),
			signIn: await sha256File(signInConfigPath),
			ids: await sha256File(idsPath),
		};

		const init2Result = await runPairStep('02-init-repeat', [
			'init',
			'--config',
			effectiveConfigPath,
		]);
		const hashesAfterRepeat = {
			central: await sha256File(centralConfigPath),
			signIn: await sha256File(signInConfigPath),
			ids: await sha256File(idsPath),
		};
		const idempotencyProblems: string[] = [];
		if (hashesBeforeRepeat.central !== hashesAfterRepeat.central) {
			idempotencyProblems.push('central-serve.jsonc changed on repeat init');
		}
		if (hashesBeforeRepeat.signIn !== hashesAfterRepeat.signIn) {
			idempotencyProblems.push('sign-in-host-node.jsonc changed on repeat init');
		}
		if (hashesBeforeRepeat.ids !== hashesAfterRepeat.ids) {
			idempotencyProblems.push('pair-ids.json changed on repeat init');
		}
		const init2Step = formatStepResult('02-init-repeat', init2Result, 0, idempotencyProblems);
		steps.push(init2Step);
		if (!init2Step.passed) throw new Error('Repeat init failed.');

		if (options.secretsFilePath !== undefined) {
			await populateSecretsFromFile(path.resolve(options.secretsFilePath), secretsPath);
		}

		// Step 2b: Confirm this pair is currently unloaded so we never touch or stop a pre-existing running pair.
		const preStatusResult = await runPairStep('02b-status-before-start', [
			'status',
			'--json',
			'--config',
			effectiveConfigPath,
		]);
		const preStatusProblems: string[] = [];
		if (preStatusResult.code === 0 && preStatusResult.signal === null) {
			const parsedPreStatus = pairStatusOutputSchema.safeParse(
				JSON.parse(await readFile(preStatusResult.stdoutFile, 'utf8')),
			);
			if (!parsedPreStatus.success) {
				preStatusProblems.push('status --json before start did not match expected schema');
			} else {
				const loaded = parsedPreStatus.data.jobs.filter((job) => job.kind === 'loaded');
				if (loaded.length > 0) {
					preStatusProblems.push(
						`Pair already has loaded LaunchAgents (${loaded.map((job) => job.label).join(', ')}); refusing to start or stop a pre-existing pair`,
					);
				}
			}
		}
		const preStatusStep = formatStepResult(
			'02b-status-before-start',
			preStatusResult,
			0,
			preStatusProblems,
		);
		steps.push(preStatusStep);
		if (!preStatusStep.passed) throw new Error('Pre-start status check failed.');

		// Step 3: start (mark startedByScript immediately so finally cleans up even on partial failure).
		startedByScript = true;
		const startResult = await runPairStep('03-start', ['start', '--config', effectiveConfigPath]);
		const startStep = formatStepResult('03-start', startResult, 0);
		steps.push(startStep);
		if (!startStep.passed) throw new Error('Pair start failed.');

		// Step 4: status --json
		const statusResult = await runPairStep('04-status', [
			'status',
			'--json',
			'--config',
			effectiveConfigPath,
		]);
		const statusProblems: string[] = [];
		if (statusResult.code === 0 && statusResult.signal === null) {
			const parsedStatus = pairStatusOutputSchema.safeParse(
				JSON.parse(await readFile(statusResult.stdoutFile, 'utf8')),
			);
			if (!parsedStatus.success) {
				statusProblems.push('status --json output did not match expected schema');
			} else {
				statusProblems.push(
					...validateRunningStatus(parsedStatus.data, {
						...topology,
						expectedConfigHashes: {
							central: hashesBeforeRepeat.central,
							signIn: hashesBeforeRepeat.signIn,
						},
					}),
				);
			}
		}
		const statusStep = formatStepResult('04-status', statusResult, 0, statusProblems);
		steps.push(statusStep);

		// Step 5: health --json (local: 5 checks)
		const healthResult = await runPairStep('05-health', [
			'health',
			'--json',
			'--config',
			effectiveConfigPath,
		]);
		const healthProblems: string[] = [];
		if (healthResult.code === 0 && healthResult.signal === null) {
			const parsedHealth = pairHealthOutputSchema.safeParse(
				JSON.parse(await readFile(healthResult.stdoutFile, 'utf8')),
			);
			if (!parsedHealth.success) {
				healthProblems.push('health --json output did not match expected schema');
			} else {
				healthProblems.push(...validateHealthOutput(parsedHealth.data, 'local'));
			}
		}
		const healthStep = formatStepResult('05-health', healthResult, 0, healthProblems);
		steps.push(healthStep);

		// Step 6: stop
		const stopResult = await runPairStep('06-stop', ['stop', '--config', effectiveConfigPath]);
		const stopStep = formatStepResult('06-stop', stopResult, 0);
		steps.push(stopStep);
		if (stopStep.passed) {
			stoppedSuccessfully = true;
		}

		// Step 7: status --json after stop (unloaded, no listeners, unmapped)
		const postStatusResult = await runPairStep('07-status-after-stop', [
			'status',
			'--json',
			'--config',
			effectiveConfigPath,
		]);
		const postStatusProblems: string[] = [];
		if (postStatusResult.code === 0 && postStatusResult.signal === null) {
			const parsedPostStatus = pairStatusOutputSchema.safeParse(
				JSON.parse(await readFile(postStatusResult.stdoutFile, 'utf8')),
			);
			if (!parsedPostStatus.success) {
				postStatusProblems.push('post-stop status --json did not match expected schema');
			} else {
				postStatusProblems.push(...validateStoppedStatus(parsedPostStatus.data, topology));
			}
		}
		const postStatusStep = formatStepResult(
			'07-status-after-stop',
			postStatusResult,
			0,
			postStatusProblems,
		);
		steps.push(postStatusStep);

		// Step 8 (optional): remote health --json --machine <host> (4 public checks)
		if (options.machine !== undefined) {
			const remoteArgs = ['health', '--json', '--machine', options.machine];
			if (options.httpsSignIn !== undefined) {
				remoteArgs.push('--https-sign-in', options.httpsSignIn);
			}
			if (options.httpsCentral !== undefined) {
				remoteArgs.push('--https-central', options.httpsCentral);
			}
			const remoteResult = await runPairStep('08-remote-health', remoteArgs);
			const remoteProblems: string[] = [];
			if (remoteResult.code === 0 && remoteResult.signal === null) {
				const parsedRemote = pairHealthOutputSchema.safeParse(
					JSON.parse(await readFile(remoteResult.stdoutFile, 'utf8')),
				);
				if (!parsedRemote.success) {
					remoteProblems.push('remote health --json did not match expected schema');
				} else {
					remoteProblems.push(...validateHealthOutput(parsedRemote.data, 'remote'));
				}
			}
			steps.push(formatStepResult('08-remote-health', remoteResult, 0, remoteProblems));
		}
	} catch (error: unknown) {
		const hasRecordedStepFailure = steps.some((step) => !step.passed);
		if (!hasRecordedStepFailure) {
			unexpectedError = error instanceof Error ? error.message : 'Unexpected journey error.';
		}
	} finally {
		if (startedByScript && !stoppedSuccessfully) {
			const cleanupResult = await runPairStep('98-cleanup-stop', [
				'stop',
				'--config',
				effectiveConfigPath,
			]);
			cleanupStopRecord = formatStepResult('98-cleanup-stop', cleanupResult, 0);
			if (cleanupStopRecord.passed) stoppedSuccessfully = true;
		}
		routerPostcheck = await captureRouterSnapshot(homeDir, pairRoot);
		await writePrivateJson(path.join(evidenceDir, '09-router-postcheck.json'), routerPostcheck);
		routerDiffs = diffRouterSnapshots(routerBaseline, routerPostcheck);
	}

	const outcomeFailures = evaluateJourneyOutcome({
		requiredSteps,
		steps,
		unexpectedError,
		startedByScript,
		stoppedSuccessfully,
		cleanupStop: cleanupStopRecord,
		routerDiffs,
	});
	const allStepsPassed = outcomeFailures.length === 0;

	const report = {
		passed: allStepsPassed,
		pairName,
		pairRoot,
		pairCliPath,
		centralBinPath,
		centralBinSha256,
		remoteHealthChecked: options.machine !== undefined,
		startedByScript,
		stoppedSuccessfully,
		routerUnchanged: routerDiffs.length === 0,
		routerDiffs,
		routerBaselineSummary: {
			processCount: routerBaseline.processes.length,
			pids: routerBaseline.processes.map((entry) => entry.pid),
			folderCount: routerBaseline.folders.length,
		},
		unexpectedError,
		outcomeFailures,
		steps,
		cleanupStop: cleanupStopRecord,
	};
	await writePrivateJson(reportPath, report);

	for (const step of steps) {
		process.stdout.write(
			`${step.step}: ${step.passed ? 'PASS' : 'FAIL'} (exit=${String(step.exitCode)}${step.signal !== null ? `, signal=${step.signal}` : ''}) — ${step.detail}\n`,
		);
	}
	if (cleanupStopRecord !== null) {
		process.stdout.write(
			`${cleanupStopRecord.step}: ${cleanupStopRecord.passed ? 'PASS' : 'FAIL'} (exit=${String(cleanupStopRecord.exitCode)}) — ${cleanupStopRecord.detail}\n`,
		);
	}
	process.stdout.write(
		`router-unchanged: ${routerDiffs.length === 0 ? 'PASS' : 'FAIL'} (processes=${routerBaseline.processes.length} [${routerBaseline.processes.map((entry) => entry.pid).join(',')}], folders=${routerBaseline.folders.length}, diffs=${routerDiffs.length})\n`,
	);
	for (const failure of outcomeFailures) {
		process.stderr.write(`Failure: ${failure}\n`);
	}
	process.stdout.write(`Report: ${reportPath}\n`);
	return allStepsPassed ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	void runSelfHostedPairJourney(process.argv.slice(2)).then((code): void => {
		process.exitCode = code;
	});
}
