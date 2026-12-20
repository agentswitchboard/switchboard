import { join } from 'node:path';

import { signInConfigurationSchema } from '@agent-collaboration/sign-in-core';
import * as hegel from '@hegeldev/hegel';
import * as gen from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';
import { z } from 'zod';

import type { PairCommandResult, RunPairCommand } from '#sign-in-host-node/pair/pair-commands';
import { initializePair, type PairFileStore } from '#sign-in-host-node/pair/pair-files';
import { createLaunchAgents, pairServices } from '#sign-in-host-node/pair/pair-launch-agents';
import {
	startBackgroundPair,
	stopPair,
	type PairLifecycle,
} from '#sign-in-host-node/pair/pair-lifecycle';
import { pairMappings, type ServeMapping } from '#sign-in-host-node/pair/pair-serve';
import {
	derivePairConfigs,
	PairRefusal,
	type PairIds,
	type PairSettings,
} from '#sign-in-host-node/pair/pair-settings';

const settings: PairSettings = {
	name: 'lab',
	root: '/tmp/lab',
	machineName: 'lab.example.ts.net',
	centralBinary: '/bin/codex-router',
	nodeBinary: '/bin/node',
	ownerEmail: 'owner@example.invalid',
	google: { clientId: 'google-client' },
	github: { clientId: 'github-client' },
	turnstileSiteKey: 'site-key',
	ports: { signIn: 9200, central: 9300, httpsSignIn: 443, httpsCentral: 8443 },
};
const ids: PairIds = {
	dbIdentity: '019f0000-0000-7000-8000-000000000001',
	genesisOpId: '019f0000-0000-7000-8000-000000000003',
	serviceId: '33333333-3333-7333-8333-333333333333',
	organizationId: '11111111-1111-7111-8111-111111111111',
	routerClientId: '22222222-2222-7222-8222-222222222222',
	adminPageClientId: 'switchboard-admin-page-lab',
	ownerFleetCliClientId: 'switchboard-fleet-cli-lab',
	ownerCliClientId: 'switchboard-owner-cli-lab',
};
const propertySettings = { testCases: 250, derandomize: true, database: hegel.Database.disabled };
const port = gen.oneOf(
	gen.sampledFrom([1, 443, 8443, 65535]),
	gen.integers({ minValue: 1, maxValue: 65535 }),
);
const dnsLabel = gen
	.text({ alphabet: 'abcdefghijklmnopqrstuvwxyz0123456789-', maxSize: 61 })
	.map((middle) => `a${middle}z`);
const centralConfig = z.object({
	signIn: z.object({
		issuer: z.string(),
		publicOrigin: z.string(),
		audience: z.string(),
		adminAudience: z.string(),
		webLinkAudience: z.string(),
		cliLinkAudience: z.string(),
		machineAudience: z.string(),
		jwksUrl: z.string(),
	}),
});
const signInConfig = z.object({
	centralSocketPath: z.string(),
	configuration: signInConfigurationSchema,
});

function httpsOrigin(host: string, httpsPort: number): string {
	return httpsPort === 443 ? `https://${host}` : `https://${host}:${httpsPort}`;
}

it('derives matching distinct Central audiences, canonical origins and a socket within the byte limit', (): void => {
	hegel.test((testCase) => {
		const machineName = testCase.draw(gen.arrays(dnsLabel, { minSize: 1, maxSize: 4 })).join('.');
		testCase.assume(machineName.length <= 253);
		const ports = {
			signIn: testCase.draw(port),
			central: testCase.draw(port),
			httpsSignIn: testCase.draw(port),
			httpsCentral: testCase.draw(port),
		};
		testCase.assume(ports.signIn !== ports.central && ports.httpsSignIn !== ports.httpsCentral);
		const pathSegment = testCase.draw(gen.sampledFrom(['x', 'é']));
		const root = `/p/${pathSegment.repeat(testCase.draw(gen.integers({ minValue: 1, maxValue: 100 })))}`;
		const input = { ...settings, machineName, ports, root };
		const expectedSocket = `${root}/central/signin.sock`;
		testCase.note(
			JSON.stringify({ machineName, ports, socketBytes: Buffer.byteLength(expectedSocket) }),
		);

		if (Buffer.byteLength(expectedSocket) >= 103) {
			expect(() => derivePairConfigs(input, ids)).toThrow(PairRefusal);
			return;
		}
		const output = derivePairConfigs(input, ids);
		const { signIn: central } = centralConfig.parse(output.central);
		const { centralSocketPath, configuration: signIn } = signInConfig.parse(output.signIn);
		const publicOrigin = httpsOrigin(machineName, ports.httpsCentral);
		const issuer = httpsOrigin(machineName, ports.httpsSignIn);
		const audiences = [
			central.audience,
			central.adminAudience,
			central.webLinkAudience,
			central.cliLinkAudience,
			central.machineAudience,
		];
		expect(audiences).toEqual([
			signIn.centralIdentityAudience,
			signIn.centralAdminAudience,
			signIn.centralWebLinkAudience,
			signIn.centralCliLinkAudience,
			signIn.machineLogin?.machineAudience,
		]);
		expect(new Set(audiences).size).toBe(5);
		expect(audiences).toEqual(
			['identity', 'admin', 'web-link', 'cli-link', 'machine'].map(
				(purpose) => `${publicOrigin}/aud/${purpose}`,
			),
		);
		expect(central.publicOrigin).toBe(publicOrigin);
		expect(signIn.centralPublicOrigin).toBe(publicOrigin);
		expect(central.issuer).toBe(issuer);
		expect(signIn.issuer).toBe(issuer);
		expect(central.jwksUrl).toBe(`${issuer}/api/auth/jwks`);
		expect(signIn.machineLogin?.linkUrlTemplate).toBe(
			`${publicOrigin}/v1/organizations/{organization_id}/link`,
		);
		expect(centralSocketPath).toBe(expectedSocket);
	}, propertySettings);
});

const mappings: readonly ServeMapping[] = [
	{ host: settings.machineName, port: 443, target: 'http://127.0.0.1:9200' },
	{ host: settings.machineName, port: 8443, target: 'http://127.0.0.1:9300' },
];

interface ServeDocument {
	readonly TCP: Record<string, { readonly HTTPS: true } | { readonly TCPForward: string }>;
	readonly Web: Record<string, { readonly Handlers: Record<string, { readonly Proxy: string }> }>;
	readonly AllowFunnel: Record<string, boolean>;
	readonly Foreground: Record<string, Pick<ServeDocument, 'TCP' | 'Web'>>;
}

function emptyServe(): ServeDocument {
	return { TCP: {}, Web: {}, AllowFunnel: {}, Foreground: {} };
}

function mapHttps(
	document: Pick<ServeDocument, 'TCP' | 'Web'>,
	mapping: ServeMapping,
	proxy: string,
): void {
	document.TCP[mapping.port] = { HTTPS: true };
	document.Web[`${mapping.host}:${mapping.port}`] = { Handlers: { '/': { Proxy: proxy } } };
}

type Ownership = 'absent' | 'owned' | 'foreign';

function unexpectedServeShape(_shape: never): never {
	throw new Error('Unexpected Serve shape');
}

function generateServePort(
	testCase: hegel.TestCase,
	mapping: ServeMapping,
	document: ServeDocument,
): Ownership {
	const shape = testCase.draw(
		gen.sampledFrom([
			'absent',
			'owned',
			'owned-slash',
			'foreign-proxy',
			'extra-handlers',
			'funnel',
			'foreground',
			'tcp',
		] as const),
	);
	const foreignProxy = `http://127.0.0.2:${testCase.draw(port)}`;
	const hostPort = `${mapping.host}:${mapping.port}`;
	switch (shape) {
		case 'absent':
			return 'absent';
		case 'owned':
		case 'owned-slash':
			mapHttps(document, mapping, shape === 'owned' ? mapping.target : `${mapping.target}/`);
			return 'owned';
		case 'foreign-proxy':
			mapHttps(document, mapping, foreignProxy);
			return 'foreign';
		case 'extra-handlers': {
			const count = testCase.draw(gen.integers({ minValue: 1, maxValue: 2 }));
			const handlers = Object.fromEntries(
				Array.from({ length: count }, (_, index) => [
					`/extra-${index}`,
					{
						Proxy: testCase.draw(
							gen.sampledFrom([foreignProxy, mapping.target, `${mapping.target}/`]),
						),
					},
				]),
			);
			document.TCP[mapping.port] = { HTTPS: true };
			document.Web[hostPort] = { Handlers: { '/': { Proxy: mapping.target }, ...handlers } };
			return 'foreign';
		}
		case 'funnel':
			mapHttps(document, mapping, mapping.target);
			document.AllowFunnel[hostPort] = true;
			return 'foreign';
		case 'foreground': {
			const session = emptyServe();
			mapHttps(session, mapping, mapping.target);
			document.Foreground[`session-${mapping.port}`] = { TCP: session.TCP, Web: session.Web };
			return 'foreign';
		}
		case 'tcp':
			document.TCP[mapping.port] = { TCPForward: '127.0.0.1:9999' };
			return 'foreign';
		default:
			return unexpectedServeShape(shape);
	}
}

const home = '/Users/test';
const domain = 'gui/501';
const runStart = { noServe: false, signal: new AbortController().signal };
const labels = ['dev.switchboard.pair.lab.central', 'dev.switchboard.pair.lab.signin'];

function commandReply(code: number, stdout = '', stderr = ''): Promise<PairCommandResult> {
	return Promise.resolve({ kind: 'returned', code, stdout, stderr });
}

function claimCommand(mapping: ServeMapping): readonly string[] {
	return ['serve', '--bg', `--https=${mapping.port}`, mapping.target];
}

function releaseCommand(mapping: ServeMapping): readonly string[] {
	return ['serve', `--https=${mapping.port}`, 'off'];
}

function plistPath(label: string): string {
	return join(home, 'Library/LaunchAgents', `${label}.plist`);
}

class PairTestSystem {
	readonly services = pairServices(settings, '/switchboard/dist/sign-in-host-node.js');
	readonly bootstraps: string[] = [];
	readonly serveCommands: (readonly string[])[] = [];
	readonly agents = new Map<string, number | null>();
	readonly plists = new Set<string>();
	readonly files = new Map<string, string>();
	readonly serve: ServeDocument;
	readonly pair: PairLifecycle;
	initialized = false;
	tailnetAvailable = true;
	foreignPort: number | null = null;
	private nextPid = 100;

	constructor(initialServe: ServeDocument = emptyServe()) {
		this.serve = structuredClone(initialServe);
		const run: RunPairCommand = (program, args) => {
			if (program === settings.centralBinary) {
				expect(args).toEqual(['central', 'serve', '--help']);
				return commandReply(0);
			}
			if (program === '/bin/launchctl') return this.runLaunchctl(args);
			expect(program).toBe('tailscale');
			return this.runServe(args);
		};
		this.pair = {
			services: this.services,
			mappings: pairMappings(settings),
			socket: '/tmp/lab/central/signin.sock',
			system: {
				run,
				agents: {
					...createLaunchAgents(home, 501, run),
					install: (service): Promise<void> => {
						this.plists.add(service.label);
						return Promise.resolve();
					},
				},
				listeners: (localPort) => Promise.resolve(this.listenerPids(localPort)),
				socketExists: () =>
					Promise.resolve((this.agents.get(this.services[0].label) ?? null) !== null),
				wait: async ({ label, ready }): Promise<void> => {
					// Model a KeepAlive restart after an external child crash.
					if (this.agents.get(label) === null) this.agents.set(label, ++this.nextPid);
					expect(await ready()).toBe(true);
				},
				startChild(): never {
					throw new Error('Background start must use LaunchAgents');
				},
			},
		};
	}

	private listenerPids(localPort: number): readonly number[] {
		if (localPort === this.foreignPort) return [42];
		const service = this.services.find(({ port: servicePort }) => servicePort === localPort);
		const pid = service === undefined ? null : (this.agents.get(service.label) ?? null);
		return pid === null ? [] : [pid];
	}

	private runLaunchctl(args: readonly string[]): Promise<PairCommandResult> {
		const [command, target, definition] = args;
		const label = labels.find((name) =>
			command === 'bootstrap'
				? target === domain && definition === plistPath(name)
				: target === `${domain}/${name}`,
		);
		if (label === undefined)
			throw new Error(`Unexpected launchctl target: ${JSON.stringify(args)}`);
		const service = this.services.find((entry) => entry.label === label);
		if (service === undefined) throw new Error(`Unexpected service definition: ${label}`);
		const pid = this.agents.get(label);
		switch (command) {
			case undefined:
				throw new Error('Missing launchctl command');
			case 'print':
				if (pid === undefined)
					return commandReply(113, '', `Could not find service "${label}" in domain`);
				return commandReply(
					0,
					[
						`path = ${plistPath(label)}`,
						`program = ${service.program}`,
						'arguments = {',
						service.program,
						...service.args,
						'}',
						...(pid === null ? [] : [`pid = ${pid}`]),
					].join('\n'),
				);
			case 'bootstrap':
				expect(args).toEqual(['bootstrap', domain, plistPath(label)]);
				expect(this.plists.has(label)).toBe(true);
				this.bootstraps.push(label);
				this.agents.set(label, ++this.nextPid);
				return commandReply(0);
			case 'bootout':
				this.agents.delete(label);
				return commandReply(0);
			default:
				throw new Error(`Unexpected launchctl command: ${command}`);
		}
	}

	private runServe(args: readonly string[]): Promise<PairCommandResult> {
		if (args[1] === 'status') {
			expect(args).toEqual(['serve', 'status', '--json']);
			return this.tailnetAvailable ? commandReply(0, JSON.stringify(this.serve)) : commandReply(1);
		}
		this.serveCommands.push(args);
		const mapping = mappings.find(({ port: httpsPort }) => args.includes(`--https=${httpsPort}`));
		if (mapping === undefined) throw new Error(`Unexpected Serve port: ${JSON.stringify(args)}`);
		expect(this.tailnetAvailable).toBe(true);
		if (args.at(-1) === 'off') {
			expect(args).toEqual(releaseCommand(mapping));
			delete this.serve.TCP[mapping.port];
			delete this.serve.Web[`${mapping.host}:${mapping.port}`];
		} else {
			expect(args).toEqual(claimCommand(mapping));
			mapHttps(this.serve, mapping, mapping.target);
		}
		return commandReply(0);
	}

	initialize(): Promise<void> {
		const files: PairFileStore = {
			enterRoot: (): Promise<'created' | 'existing'> => {
				if (this.initialized) return Promise.resolve('existing');
				this.initialized = true;
				return Promise.resolve('created');
			},
			read: (path) => Promise.resolve(this.files.get(path) ?? null),
			write: (path, value) => {
				this.files.set(path, value);
				return Promise.resolve();
			},
			createSecrets: (path) => {
				this.files.set(path, 'fixture secrets');
				return Promise.resolve();
			},
		};
		return initializePair({ settings, rewrite: false, files });
	}

	snapshot(): object {
		return structuredClone({
			agents: this.agents,
			serve: this.serve,
			plists: this.plists,
			files: this.files,
			bootstraps: this.bootstraps,
			serveCommands: this.serveCommands,
		});
	}
}

it('claims only absent Serve ports, releases only owned ports and refuses a foreign mapping before any start effects', async (): Promise<void> => {
	await hegel.testAsync(async (testCase) => {
		const document = emptyServe();
		const ownership = mappings.map((mapping) => generateServePort(testCase, mapping, document));
		for (const otherPort of testCase.draw(gen.sets(port, { maxSize: 5 }))) {
			if (mappings.some((mapping) => mapping.port === otherPort)) continue;
			generateServePort(
				testCase,
				{
					host: 'neighbor.example.ts.net',
					port: otherPort,
					target: 'http://127.0.0.1:9430',
				},
				document,
			);
		}
		testCase.note(JSON.stringify({ ownership, document }));
		const system = new PairTestSystem(document);
		const foreign = ownership.includes('foreign');
		const before = system.snapshot();
		if (foreign) {
			await expect(startBackgroundPair(system.pair, runStart)).rejects.toThrow(PairRefusal);
			expect(system.snapshot()).toEqual(before);
		} else {
			await startBackgroundPair(system.pair, runStart);
		}
		expect(system.serveCommands).toEqual(
			foreign
				? []
				: mappings.flatMap((mapping, index) =>
						ownership[index] === 'absent' ? [claimCommand(mapping)] : [],
					),
		);
		const count = system.serveCommands.length;
		expect(await stopPair(system.pair)).toBe(0);
		const releaseExpected = mappings.filter((_, index) => !foreign || ownership[index] === 'owned');
		expect(system.serveCommands.slice(count)).toEqual(releaseExpected.map(releaseCommand));
		const retained = structuredClone(document);
		for (const mapping of releaseExpected) {
			delete retained.TCP[mapping.port];
			delete retained.Web[`${mapping.host}:${mapping.port}`];
		}
		expect(system.serve).toEqual(retained);
	}, propertySettings);
});

interface LifecycleScenario {
	readonly system: PairTestSystem;
	readonly model: {
		initialized: boolean;
		tailnetAvailable: boolean;
		foreignPort: number | null;
		readonly loaded: Set<string>;
		readonly running: Set<string>;
		readonly ownedHttps: Set<number>;
	};
}

function createLifecycleScenario(): LifecycleScenario {
	return {
		system: new PairTestSystem(),
		model: {
			initialized: false,
			tailnetAvailable: true,
			foreignPort: null,
			loaded: new Set(),
			running: new Set(),
			ownedHttps: new Set(),
		},
	};
}

const lifecycleMachine: hegel.stateful.StateMachine<LifecycleScenario> = {
	rules: {
		init: async (_testCase, { system, model }) => {
			await system.initialize();
			model.initialized = true;
		},
		start: async (testCase, { system, model }) => {
			testCase.assume(model.initialized);
			const before = system.snapshot();
			if (!model.tailnetAvailable || model.foreignPort !== null) {
				await expect(startBackgroundPair(system.pair, runStart)).rejects.toThrow(PairRefusal);
				expect(system.snapshot()).toEqual(before);
				return;
			}
			const expectedLabels = labels.filter((label) => !model.loaded.has(label));
			const expectedClaims = mappings.filter(
				({ port: httpsPort }) => !model.ownedHttps.has(httpsPort),
			);
			const bootstraps = system.bootstraps.length;
			const commands = system.serveCommands.length;
			await startBackgroundPair(system.pair, runStart);
			expect(system.bootstraps.slice(bootstraps)).toEqual(expectedLabels);
			expect(system.serveCommands.slice(commands)).toEqual(expectedClaims.map(claimCommand));
			for (const label of labels) {
				model.loaded.add(label);
				model.running.add(label);
			}
			for (const mapping of mappings) model.ownedHttps.add(mapping.port);
		},
		stop: async (testCase, { system, model }) => {
			testCase.assume(model.initialized);
			const occupiedTargetHasMapping = mappings.some(
				({ port: httpsPort, target }) =>
					model.ownedHttps.has(httpsPort) && target === `http://127.0.0.1:${model.foreignPort}`,
			);
			const before = system.snapshot();
			if (model.tailnetAvailable && occupiedTargetHasMapping) {
				await expect(stopPair(system.pair)).rejects.toThrow(PairRefusal);
				expect(system.snapshot()).toEqual(before);
				return;
			}
			expect(await stopPair(system.pair)).toBe(model.tailnetAvailable ? 0 : 1);
			model.loaded.clear();
			model.running.clear();
			if (model.tailnetAvailable) model.ownedHttps.clear();
		},
		childCrashes: (testCase, { system, model }) => {
			testCase.assume(model.running.size > 0);
			const label = testCase.draw(gen.sampledFrom([...model.running]));
			model.running.delete(label);
			system.agents.set(label, null);
		},
		tailscaleAvailabilityChanges: (testCase, { system, model }) => {
			const available = testCase.draw(gen.booleans());
			model.tailnetAvailable = available;
			system.tailnetAvailable = available;
		},
		foreignListenerAppears: (testCase, { system, model }) => {
			testCase.assume(model.foreignPort === null);
			const freePorts = system.services.filter(({ label }) => !model.running.has(label));
			testCase.assume(freePorts.length > 0);
			const { port: localPort } = testCase.draw(gen.sampledFrom(freePorts));
			model.foreignPort = localPort;
			system.foreignPort = localPort;
		},
	},
	invariants: {
		pairEffectsMatchModel: {
			alwaysCheck: true,
			check: (_testCase, { system, model }): void => {
				expect(system.initialized).toBe(model.initialized);
				expect(system.files.size).toBe(model.initialized ? 4 : 0);
				expect(new Set(system.agents.keys())).toEqual(model.loaded);
				expect(
					new Set([...system.agents].filter(([, pid]) => pid !== null).map(([label]) => label)),
				).toEqual(model.running);
				const expectedServe = emptyServe();
				for (const mapping of mappings) {
					if (model.ownedHttps.has(mapping.port)) mapHttps(expectedServe, mapping, mapping.target);
				}
				expect(system.serve).toEqual(expectedServe);
			},
		},
	},
};

it('keeps launchctl scoped, makes repeat starts idempotent, leaves refused starts unchanged and clears owned state after stop', async (): Promise<void> => {
	await hegel.testAsync(async (testCase) => {
		await hegel.stateful.runAsync(testCase, lifecycleMachine, createLifecycleScenario(), {
			stepCount: 30,
		});
	}, propertySettings);
});
