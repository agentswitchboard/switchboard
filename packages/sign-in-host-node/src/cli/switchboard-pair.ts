#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { initializePairSigningKeys } from '#sign-in-host-node/pair/initialize-pair-signing-keys';
import { runPairCommand } from '#sign-in-host-node/pair/pair-commands';
import {
	assertCompletedSecrets,
	createPairFileStore,
	initializePair,
	readInitializedPair,
	readPrivatePairFile,
} from '#sign-in-host-node/pair/pair-files';
import { checkPairHealth, probeWebSocketUpgrade } from '#sign-in-host-node/pair/pair-health';
import { createLaunchAgents, pairServices } from '#sign-in-host-node/pair/pair-launch-agents';
import { stopPair, type PairLifecycle } from '#sign-in-host-node/pair/pair-lifecycle';
import { resolveLocalPairSettings } from '#sign-in-host-node/pair/pair-local-settings';
import {
	listenerPids,
	socketExists,
	startPairChild,
	waitForService,
} from '#sign-in-host-node/pair/pair-processes';
import { pairMappings, readServeStatus } from '#sign-in-host-node/pair/pair-serve';
import {
	machineNameSchema,
	pairOrigins,
	pairPortSchema,
	PairRefusal,
	parsePairInput,
} from '#sign-in-host-node/pair/pair-settings';
import { runPairStart } from '#sign-in-host-node/pair/pair-start-command';

const usage = `Usage: switchboard-pair <init|start|stop|status|health> [--config pair.jsonc]
  init [--rewrite]
  start [--foreground] [--no-serve]
  stop
  status [--json]
  health [--json] [--machine NAME [--https-sign-in PORT] [--https-central PORT]]
`;

const commandOptions = {
	init: ['config', 'rewrite'],
	start: ['config', 'foreground', 'no-serve'],
	stop: ['config'],
	status: ['config', 'json'],
	health: ['config', 'json', 'machine', 'https-sign-in', 'https-central'],
};

function parsePairArgs(args: string[]): {
	readonly command: keyof typeof commandOptions;
	readonly options: ReturnType<typeof readOptions>;
} {
	const [command, ...flags] = args;
	if (
		command !== 'init' &&
		command !== 'start' &&
		command !== 'stop' &&
		command !== 'status' &&
		command !== 'health'
	)
		throw new PairRefusal(usage.trim());
	const options = readOptions(flags);
	for (const flag of Object.keys(options)) {
		if (!commandOptions[command].includes(flag))
			throw new PairRefusal(`Unexpected option --${flag} for ${command}.`);
	}
	if (
		options.machine === undefined &&
		(options['https-sign-in'] !== undefined || options['https-central'] !== undefined)
	)
		throw new PairRefusal('HTTPS port overrides require --machine.');
	if (options.machine !== undefined && options.config !== undefined)
		throw new PairRefusal('Remote health uses --machine and its HTTPS ports.');
	return { command, options };
}

function readOptions(flags: string[]): {
	readonly config?: string;
	readonly rewrite?: boolean;
	readonly foreground?: boolean;
	readonly 'no-serve'?: boolean;
	readonly json?: boolean;
	readonly machine?: string;
	readonly 'https-sign-in'?: string;
	readonly 'https-central'?: string;
} {
	try {
		const parsed = parseArgs({
			args: flags,
			options: {
				config: { type: 'string' },
				rewrite: { type: 'boolean' },
				foreground: { type: 'boolean' },
				'no-serve': { type: 'boolean' },
				json: { type: 'boolean' },
				machine: { type: 'string' },
				'https-sign-in': { type: 'string' },
				'https-central': { type: 'string' },
			},
			tokens: true,
		});
		const names = parsed.tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : []));
		if (new Set(names).size !== names.length) throw new Error('Repeated option');
		return parsed.values;
	} catch {
		throw new PairRefusal(usage.trim());
	}
}

function printResult(value: object, lines: readonly string[], json: boolean): void {
	process.stdout.write(`${json ? JSON.stringify(value) : lines.join('\n')}\n`);
}

async function runHealth(
	props: Omit<Parameters<typeof checkPairHealth>[0], 'transport'>,
	json: boolean,
): Promise<void> {
	const results = await checkPairHealth({
		...props,
		transport: { fetch, upgrade: probeWebSocketUpgrade },
	});
	printResult(
		{ checks: results },
		results.map((result) =>
			result.kind === 'passed' ? `${result.check}: passed` : `${result.check}: ${result.detail}`,
		),
		json,
	);
	if (results.some((result) => result.kind === 'failed')) process.exitCode = 1;
}

async function runStart(pair: PairLifecycle, foreground: boolean, noServe: boolean): Promise<void> {
	const result = await runPairStart({
		pair,
		foreground,
		noServe,
		onReady(): void {
			process.stdout.write(foreground ? 'Pair ready in foreground.\n' : 'Pair ready.\n');
		},
		watchSignals(onSignal): () => void {
			const onInterrupt = (): void => onSignal('SIGINT');
			const onTerminate = (): void => onSignal('SIGTERM');
			process.on('SIGINT', onInterrupt);
			process.on('SIGTERM', onTerminate);
			return (): void => {
				process.off('SIGINT', onInterrupt);
				process.off('SIGTERM', onTerminate);
			};
		},
	});
	if (result.kind === 'interrupted') {
		process.stderr.write('Pair startup was interrupted and rolled back.\n');
		process.exitCode = result.exitCode;
	}
}

function listeners(port: number): Promise<readonly number[]> {
	return listenerPids(runPairCommand, port);
}

async function runLocalPair(args: ReturnType<typeof parsePairArgs>): Promise<void> {
	const { command, options } = args;
	const home = homedir();
	const input = parsePairInput(
		await readFile(options.config ?? 'pair.jsonc', 'utf8').catch((): never => {
			throw new PairRefusal('Cannot read pair.jsonc. Use --config to select it.');
		}),
	);
	const needsServe = command === 'start' && options['no-serve'] !== true;
	const mode = needsServe
		? 'start-with-serve'
		: command === 'stop' || command === 'status'
			? 'stop-or-status'
			: 'local';
	const { settings, serveInspection } = await resolveLocalPairSettings({
		input,
		home,
		nodeBinary: process.execPath,
		mode,
		run: runPairCommand,
	});
	const localMachine = settings.machineName;
	if (command === 'init') {
		await initializePair({
			settings,
			rewrite: options.rewrite === true,
			files: createPairFileStore(home),
		});
		process.stdout.write(`Pair configuration: ${settings.root}/config\n`);
		return;
	}
	const initialized = await readInitializedPair(settings, home);
	const readPin = (): Promise<string | null> => readPrivatePairFile(initialized.paths.rpId);
	if (command === 'health') {
		await runHealth(
			{
				origins: pairOrigins(localMachine, settings.ports.httpsSignIn, settings.ports.httpsCentral),
				target: {
					kind: 'local',
					organizationId: initialized.ids.organizationId,
					machineName: localMachine,
					readPin,
				},
			},
			options.json === true,
		);
		return;
	}
	const uid = process.getuid?.();
	if (process.platform !== 'darwin' || uid === undefined)
		throw new PairRefusal('Pair lifecycle commands require macOS.');
	const services = pairServices(
		settings,
		fileURLToPath(new URL('./sign-in-host-node.js', import.meta.url)),
	);
	const mappings = pairMappings(settings);
	const agents = createLaunchAgents(home, uid, runPairCommand);
	const pair: PairLifecycle = {
		services,
		mappings,
		socket: initialized.paths.socket,
		system: {
			run: runPairCommand,
			agents,
			listeners,
			socketExists,
			wait: waitForService,
			startChild: startPairChild,
		},
	};
	if (command === 'start') {
		await assertCompletedSecrets(initialized.paths.secrets);
		await initializePairSigningKeys(initialized.paths.signInConfig, initialized.ids.genesisOpId);
		await runStart(pair, options.foreground === true, options['no-serve'] === true);
		return;
	}
	if (command === 'stop') {
		const exitCode = await stopPair(pair, serveInspection);
		if (exitCode === 1) {
			process.stderr.write('Pair stop was incomplete. Inspect status before retrying.\n');
			process.exitCode = exitCode;
			return;
		}
		process.stdout.write('Pair stopped.\n');
		return;
	}
	const [jobs, tcp, https, pin] = await Promise.all([
		Promise.all(services.map(agents.inspect)),
		Promise.all(
			services.map(async (service) => ({
				port: service.port,
				pids: await listeners(service.port),
			})),
		),
		serveInspection === 'inspect'
			? readServeStatus(runPairCommand, mappings).catch(() => null)
			: Promise.resolve(null),
		readPin(),
	]);
	const rpId = pin?.trim() ?? null;
	const { configHashes } = initialized;
	const httpsStatus = https ?? mappings.map(({ port }) => ({ kind: 'unavailable' as const, port }));
	printResult(
		{ jobs, listeners: tcp, https: httpsStatus, rpId, configHashes },
		[
			...jobs.map((job) =>
				job.kind === 'loaded'
					? `${job.label}: loaded, PID ${job.pid ?? 'none'}, last exit ${job.lastExitStatus ?? 'unknown'}, owned ${job.owned}`
					: `${job.label}: unloaded`,
			),
			...tcp.map(
				({ port, pids }) => `TCP ${port}: ${pids.length > 0 ? pids.join(', ') : 'no listener'}`,
			),
			...httpsStatus.map(
				(status) =>
					`HTTPS ${status.port}: ${status.kind}${status.kind === 'own' ? ` → ${status.target}` : ''}`,
			),
			`Passkey RP ID: ${rpId ?? 'un-pinned'}`,
			`Central config SHA-256: ${configHashes.central}`,
			`Sign-in config SHA-256: ${configHashes.signIn}`,
		],
		options.json === true,
	);
	if (https === null) process.exitCode = 1;
}

async function runPairCli(args: string[]): Promise<void> {
	if ((args.length === 1 && args[0] === '--help') || (args.length === 2 && args[1] === '--help')) {
		process.stdout.write(usage);
		return;
	}
	const parsed = parsePairArgs(args);
	const { options } = parsed;
	if (options.machine === undefined) return runLocalPair(parsed);
	const machine = machineNameSchema.safeParse(options.machine);
	const httpsSignIn = pairPortSchema.safeParse(options['https-sign-in'] ?? '443');
	const httpsCentral = pairPortSchema.safeParse(options['https-central'] ?? '8443');
	if (
		!machine.success ||
		!httpsSignIn.success ||
		!httpsCentral.success ||
		httpsSignIn.data === httpsCentral.data
	)
		throw new PairRefusal('Remote health requires a DNS name and two distinct HTTPS ports.');
	await runHealth(
		{
			origins: pairOrigins(machine.data, httpsSignIn.data, httpsCentral.data),
			target: { kind: 'remote' },
		},
		options.json === true,
	);
}

void runPairCli(process.argv.slice(2)).catch((error: unknown): void => {
	process.stderr.write(`${error instanceof Error ? error.message : 'Pair operation failed.'}\n`);
	process.exitCode = error instanceof PairRefusal ? 2 : 1;
});
