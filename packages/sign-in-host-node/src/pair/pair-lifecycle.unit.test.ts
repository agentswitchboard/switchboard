import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import type { RunPairCommand } from '#sign-in-host-node/pair/pair-commands';
import {
	createPairFileStore,
	initializePair,
	readInitializedPair,
} from '#sign-in-host-node/pair/pair-files';
import {
	createLaunchAgents,
	pairServices,
	renderLaunchAgent,
} from '#sign-in-host-node/pair/pair-launch-agents';
import {
	startBackgroundPair,
	stopPair,
	type PairLifecycle,
} from '#sign-in-host-node/pair/pair-lifecycle';
import { resolveLocalPairSettings } from '#sign-in-host-node/pair/pair-local-settings';
import { pairMappings } from '#sign-in-host-node/pair/pair-serve';
import { parsePairInput, type PairSettings } from '#sign-in-host-node/pair/pair-settings';
import { runPairStart } from '#sign-in-host-node/pair/pair-start-command';

const settings: PairSettings = {
	name: 'lab',
	root: '/tmp/lab',
	machineName: 'lab.example.ts.net',
	ports: { signIn: 9200, central: 9300, httpsSignIn: 443, httpsCentral: 8443 },
	centralBinary: '/bin/codex-router',
	nodeBinary: '/bin/node',
	ownerEmail: 'owner@example.invalid',
	google: { clientId: 'google-client' },
	github: { clientId: 'github-client' },
	turnstileSiteKey: 'site-key',
};

function answer(code: number, stdout = '', stderr = ''): ReturnType<RunPairCommand> {
	return Promise.resolve({ kind: 'returned', code, stdout, stderr });
}

function fakeSystem(
	options: {
		readonly foreignPort?: number;
		readonly badCentral?: boolean;
		readonly mapping?: { readonly port: number; readonly target: string };
		readonly foreignAgent?: boolean;
		readonly failClaim?: number;
		readonly failRelease?: number;
		readonly pairSettings?: PairSettings;
	} = {},
): { readonly pair: PairLifecycle; readonly mutations: readonly string[][] } {
	const home = '/fixture-home';
	const pairSettings = options.pairSettings ?? settings;
	const services = pairServices(pairSettings, '/switchboard/dist/sign-in-host-node.js');
	const running = new Map<string, number>();
	const mutations: string[][] = [];
	const serve = new Map<number, string>();
	if (options.mapping !== undefined) serve.set(options.mapping.port, options.mapping.target);
	if (options.foreignAgent === true) running.set(services[0].label, 222);

	const run: PairLifecycle['system']['run'] = (program, args) => {
		const [command, target, option, proxy] = args;
		if (program === pairSettings.centralBinary) return answer(options.badCentral === true ? 1 : 0);
		if (program === '/bin/launchctl') {
			const service = services.find(
				({ label }) =>
					target?.endsWith(`/${label}`) === true || option?.endsWith(`/${label}.plist`) === true,
			);
			if (service === undefined) throw new Error('Unexpected LaunchAgent');
			const pid = running.get(service.label);
			const path = `${home}/Library/LaunchAgents/${service.label}.plist`;
			switch (command) {
				case undefined:
					throw new Error('Missing launchctl command');
				case 'print':
					if (pid === undefined)
						return answer(113, '', `Could not find service "${service.label}" in domain`);
					return answer(
						0,
						[
							`\tpath = ${path}`,
							`\tprogram = ${options.foreignAgent === true ? '/foreign/program' : service.program}`,
							'\targuments = {',
							...[service.program, ...service.args].map((arg) => `\t\t${arg}`),
							'\t}',
							`\tpid = ${pid}`,
							'\tlast exit code = 0',
						].join('\n'),
					);
				case 'bootstrap':
					running.set(service.label, service.port + 1000);
					mutations.push([...args]);
					return answer(0);
				case 'bootout':
					running.delete(service.label);
					mutations.push([...args]);
					return answer(0);
				default:
					throw new Error('Unexpected launchctl command');
			}
		}
		if (program === 'tailscale' && command === 'serve') {
			if (target === 'status')
				return answer(
					0,
					JSON.stringify({
						TCP: Object.fromEntries([...serve.keys()].map((port) => [port, { HTTPS: true }])),
						Web: Object.fromEntries(
							[...serve].map(([port, destination]) => [
								`${pairSettings.machineName}:${port}`,
								{ Handlers: { '/': { Proxy: destination } } },
							]),
						),
					}),
				);
			mutations.push([...args]);
			if (target === '--bg' && option === `--https=${options.failClaim}`) return answer(1);
			if (option === 'off' && target === `--https=${options.failRelease}`) return answer(1);
			if (target === '--bg' && proxy !== undefined) serve.set(Number(option?.split('=')[1]), proxy);
			if (option === 'off') serve.delete(Number(target?.split('=')[1]));
			return answer(0);
		}
		throw new Error('Unexpected system command');
	};
	const adapter = createLaunchAgents(home, 501, run);
	return {
		mutations,
		pair: {
			services,
			mappings: pairMappings(pairSettings),
			socket: '/tmp/lab/central/signin.sock',
			system: {
				run,
				agents: { ...adapter, install: () => Promise.resolve() },
				listeners(port): Promise<readonly number[]> {
					if (port === options.foreignPort) return Promise.resolve([73]);
					const service = services.find((candidate) => candidate.port === port);
					const pid = service === undefined ? undefined : running.get(service.label);
					return Promise.resolve(pid === undefined ? [] : [pid]);
				},
				socketExists: () => Promise.resolve(true),
				async wait({ ready }): Promise<void> {
					if (!(await ready())) throw new Error('Fake listener was not ready');
				},
				startChild(): never {
					throw new Error('Unexpected child spawn');
				},
			},
		},
	};
}

const start = { noServe: false, signal: new AbortController().signal };

it('writes only its two LaunchAgent and Serve commands, with idempotent repeats', async (): Promise<void> => {
	const { pair, mutations } = fakeSystem({
		mapping: { port: 443, target: 'http://127.0.0.1:9200' },
	});
	await startBackgroundPair(pair, start);
	await startBackgroundPair(pair, start);
	await stopPair(pair);
	await stopPair(pair);
	expect(mutations).toEqual([
		[
			'bootstrap',
			'gui/501',
			'/fixture-home/Library/LaunchAgents/dev.switchboard.pair.lab.central.plist',
		],
		[
			'bootstrap',
			'gui/501',
			'/fixture-home/Library/LaunchAgents/dev.switchboard.pair.lab.signin.plist',
		],
		['serve', '--bg', '--https=8443', 'http://127.0.0.1:9300'],
		['serve', '--https=443', 'off'],
		['serve', '--https=8443', 'off'],
		['bootout', 'gui/501/dev.switchboard.pair.lab.signin'],
		['bootout', 'gui/501/dev.switchboard.pair.lab.central'],
	]);
});

const pairBootouts = [
	['bootout', 'gui/501/dev.switchboard.pair.lab.signin'],
	['bootout', 'gui/501/dev.switchboard.pair.lab.central'],
];

it('stops both agents and returns 1 when Tailscale discovery fails and the initialized pair supplies its name', async (): Promise<void> => {
	const home = await mkdtemp(join(tmpdir(), 'del08-offline-'));
	try {
		const initialized = { ...settings, root: join(home, 'pair') };
		await initializePair({
			settings: initialized,
			rewrite: false,
			files: createPairFileStore(home),
		});
		const { machineName, ...input } = initialized;
		const { pair, mutations } = fakeSystem({ pairSettings: initialized });
		await startBackgroundPair(pair, start);
		const beforeStop = mutations.length;
		const tailscaleCommands: (readonly string[])[] = [];
		const offline: RunPairCommand = (program, args) => {
			if (program !== 'tailscale') return pair.system.run(program, args);
			tailscaleCommands.push(args);
			return answer(1);
		};

		const local = await resolveLocalPairSettings({
			input: parsePairInput(JSON.stringify(input)),
			home,
			nodeBinary: initialized.nodeBinary,
			mode: 'stop-or-status',
			run: offline,
		});
		expect(local.settings.machineName).toBe(machineName);
		await readInitializedPair(local.settings, home);
		expect(
			await stopPair({ ...pair, system: { ...pair.system, run: offline } }, local.serveInspection),
		).toBe(1);
		expect(tailscaleCommands).toEqual([['status', '--json']]);
		expect(mutations.slice(beforeStop)).toEqual(pairBootouts);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

it('continues to boot out the agents after a Serve release fails', async (): Promise<void> => {
	const { pair, mutations } = fakeSystem({ failRelease: 443 });
	await startBackgroundPair(pair, start);
	const beforeStop = mutations.length;
	expect(await stopPair(pair)).toBe(1);
	expect(mutations.slice(beforeStop)).toEqual([
		['serve', '--https=443', 'off'],
		['serve', '--https=8443', 'off'],
		...pairBootouts,
	]);
});

it.each([
	['SIGINT', 130],
	['SIGTERM', 143],
] as const)(
	'rolls back an interrupted background start on %s and returns %i',
	async (signal, exitCode): Promise<void> => {
		const { pair, mutations } = fakeSystem();
		const interrupts: { notify?: (observed: typeof signal) => void } = {};
		const ready: string[] = [];
		const result = await runPairStart({
			pair: {
				...pair,
				system: {
					...pair.system,
					wait({ signal: abort }): Promise<void> {
						interrupts.notify?.(signal);
						abort.throwIfAborted();
						return Promise.reject(new Error('Expected an interrupt'));
					},
				},
			},
			foreground: false,
			noServe: true,
			onReady: () => {
				ready.push('ready');
			},
			watchSignals(onSignal): () => void {
				interrupts.notify = onSignal;
				return (): void => {
					delete interrupts.notify;
				};
			},
		});
		expect(result).toEqual({ kind: 'interrupted', exitCode });
		expect(ready).toEqual([]);
		expect(interrupts.notify).toBeUndefined();
		expect(mutations).toEqual([
			[
				'bootstrap',
				'gui/501',
				'/fixture-home/Library/LaunchAgents/dev.switchboard.pair.lab.central.plist',
			],
			['bootout', 'gui/501/dev.switchboard.pair.lab.central'],
		]);
	},
);

it('refuses a foreign HTTPS mapping on either port before starting or mapping either service', async (): Promise<void> => {
	const { pair, mutations } = fakeSystem({
		mapping: { port: 8443, target: 'http://127.0.0.1:9123' },
	});
	await expect(startBackgroundPair(pair, start)).rejects.toThrow(
		'8443 already has a different mapping',
	);
	await stopPair(pair);
	expect(mutations).toEqual([]);
});

it('starts both services when an unrelated loopback listener uses the Tailscale HTTPS port', async (): Promise<void> => {
	const { pair, mutations } = fakeSystem({ foreignPort: 443 });
	await startBackgroundPair(pair, start);
	expect(mutations).toEqual([
		[
			'bootstrap',
			'gui/501',
			'/fixture-home/Library/LaunchAgents/dev.switchboard.pair.lab.central.plist',
		],
		[
			'bootstrap',
			'gui/501',
			'/fixture-home/Library/LaunchAgents/dev.switchboard.pair.lab.signin.plist',
		],
		['serve', '--bg', '--https=443', 'http://127.0.0.1:9200'],
		['serve', '--bg', '--https=8443', 'http://127.0.0.1:9300'],
	]);
});

it('refuses a different listener, a reserved port, and a central binary that lacks the command', async (): Promise<void> => {
	const collision = fakeSystem({ foreignPort: 9300 });
	await expect(startBackgroundPair(collision.pair, start)).rejects.toThrow(
		'9300 already has a different listener',
	);
	const reserved = fakeSystem();
	await expect(
		startBackgroundPair(
			{
				...reserved.pair,
				services: [{ ...reserved.pair.services[0], port: 19741 }, reserved.pair.services[1]],
			},
			start,
		),
	).rejects.toThrow('19741 is reserved');
	const invalid = fakeSystem({ badCentral: true });
	await expect(startBackgroundPair(invalid.pair, start)).rejects.toThrow(
		'centralBinary must support',
	);
	expect([...collision.mutations, ...reserved.mutations, ...invalid.mutations]).toEqual([]);
});

it('leaves an exact HTTPS mapping in place when another service is using its local target', async (): Promise<void> => {
	const { pair, mutations } = fakeSystem({
		foreignPort: 9300,
		mapping: { port: 8443, target: 'http://127.0.0.1:9300' },
	});
	await expect(stopPair(pair)).rejects.toThrow('different local service');
	expect(mutations).toEqual([]);
});

it('undoes the first mapping and both new agents when the second mapping fails', async (): Promise<void> => {
	const { pair, mutations } = fakeSystem({ failClaim: 8443 });
	await expect(startBackgroundPair(pair, start)).rejects.toThrow(
		'Could not claim Tailscale HTTPS port 8443',
	);
	expect(mutations.slice(2)).toEqual([
		['serve', '--bg', '--https=443', 'http://127.0.0.1:9200'],
		['serve', '--bg', '--https=8443', 'http://127.0.0.1:9300'],
		['serve', '--https=443', 'off'],
		['bootout', 'gui/501/dev.switchboard.pair.lab.signin'],
		['bootout', 'gui/501/dev.switchboard.pair.lab.central'],
	]);
});

it('refuses to start or stop an identically named job with a different program', async (): Promise<void> => {
	const { pair, mutations } = fakeSystem({ foreignAgent: true });
	await expect(startBackgroundPair(pair, start)).rejects.toThrow('different definition');
	await expect(stopPair(pair)).rejects.toThrow('different definition');
	expect(mutations).toEqual([]);
});

it('renders the isolated plist with arrays and XML-escaped paths', (): void => {
	const [central] = pairServices({ ...settings, root: '/tmp/lab&team' }, '/unused');
	const plist = renderLaunchAgent(central);
	expect(plist).toContain('<string>dev.switchboard.pair.lab.central</string>');
	expect(plist).toContain('<string>/bin/codex-router</string>');
	expect(plist).toContain('<string>/tmp/lab&amp;team/config/central-serve.jsonc</string>');
	expect(plist).toContain('<string>/tmp/lab&amp;team/central/stdout.log</string>');
	expect(plist).not.toContain('sign-in.secrets.json');
});
