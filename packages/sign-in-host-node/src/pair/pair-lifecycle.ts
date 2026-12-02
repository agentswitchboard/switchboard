import type { RunPairCommand } from '#sign-in-host-node/pair/pair-commands';
import {
	assertOwnAgent,
	type LaunchAgents,
	type LaunchAgentStatus,
	type PairService,
} from '#sign-in-host-node/pair/pair-launch-agents';
import type { PairChild } from '#sign-in-host-node/pair/pair-processes';
import {
	changeServe,
	preflightServe,
	readServeStatus,
	type ServeMapping,
} from '#sign-in-host-node/pair/pair-serve';
import { PairRefusal } from '#sign-in-host-node/pair/pair-settings';

const reservedPorts = new Set([18787, 19741, 19742, 28741, 43127]);

export interface PairLifecycleSystem {
	readonly run: RunPairCommand;
	readonly agents: LaunchAgents;
	readonly listeners: (port: number) => Promise<readonly number[]>;
	readonly socketExists: (path: string) => Promise<boolean>;
	readonly wait: (props: {
		readonly ready: () => Promise<boolean>;
		readonly label: string;
		readonly signal: AbortSignal;
	}) => Promise<void>;
	readonly startChild: (service: PairService) => PairChild;
}

export interface PairLifecycle {
	readonly services: readonly [PairService, PairService];
	readonly mappings: readonly ServeMapping[];
	readonly socket: string;
	readonly system: PairLifecycleSystem;
}

async function inspectPairAgents(pair: PairLifecycle): Promise<readonly LaunchAgentStatus[]> {
	const jobs = await Promise.all(pair.services.map(pair.system.agents.inspect));
	for (const job of jobs) assertOwnAgent(job);
	return jobs;
}

function launchedPid(status: LaunchAgentStatus | undefined): number | null {
	return status?.kind === 'loaded' ? status.pid : null;
}

async function preflightStart(
	pair: PairLifecycle,
	jobs: readonly LaunchAgentStatus[],
	mappings: readonly ServeMapping[],
): Promise<void> {
	const { services, system } = pair;
	for (const port of [
		...services.map((service) => service.port),
		...pair.mappings.map((mapping) => mapping.port),
	]) {
		if (reservedPorts.has(port)) throw new PairRefusal(`Port ${port} is reserved for the Router.`);
	}
	const ports = new Set([
		...services.map((service) => service.port),
		...mappings.map(({ port }) => port),
	]);
	await Promise.all(
		[...ports].map(async (port): Promise<void> => {
			const serviceIndex = services.findIndex((service) => service.port === port);
			if ((await system.listeners(port)).some((pid) => pid !== launchedPid(jobs[serviceIndex])))
				throw new PairRefusal(`Local port ${port} already has a different listener.`);
		}),
	);
	const { program } = services[0];
	const help = await system.run(program, ['central', 'serve', '--help']);
	if (help.kind !== 'returned' || help.code !== 0)
		throw new PairRefusal('centralBinary must support central serve --help.');
	if (mappings.length > 0) await preflightServe(system.run, mappings);
}

async function waitForReady(props: {
	readonly pair: PairLifecycle;
	readonly service: PairService;
	readonly getPid: () => Promise<number | null>;
	readonly signal: AbortSignal;
}): Promise<void> {
	const { pair, service, getPid, signal } = props;
	await pair.system.wait({
		label: service.label,
		signal,
		async ready(): Promise<boolean> {
			const pid = await getPid();
			if (pid === null) return false;
			const listeners = await pair.system.listeners(service.port);
			if (listeners.length !== 1 || listeners[0] !== pid) return false;
			return service !== pair.services[0] || (await pair.system.socketExists(pair.socket));
		},
	});
}

async function cleanUp(effects: readonly (() => Promise<void>)[]): Promise<void> {
	let failures = 0;
	for (const effect of effects.toReversed()) {
		try {
			await effect();
		} catch {
			failures += 1;
		}
	}
	if (failures > 0) throw new Error('Pair cleanup was incomplete. Inspect status before retrying.');
}

async function claimMappings(props: {
	readonly pair: PairLifecycle;
	readonly mappings: readonly ServeMapping[];
	readonly undo: (() => Promise<void>)[];
	readonly signal: AbortSignal;
}): Promise<void> {
	const { pair, mappings, undo, signal } = props;
	for (const mapping of mappings) {
		signal.throwIfAborted();
		if (await changeServe(pair.system.run, mapping, 'claim')) {
			undo.push(async (): Promise<void> => {
				await changeServe(pair.system.run, mapping, 'release');
			});
		}
	}
}

export async function startBackgroundPair(
	pair: PairLifecycle,
	options: { readonly noServe: boolean; readonly signal: AbortSignal },
): Promise<void> {
	const { system, services } = pair;
	const { signal } = options;
	const jobs = await inspectPairAgents(pair);
	const mappings = options.noServe ? [] : pair.mappings;
	await preflightStart(pair, jobs, mappings);
	for (const [index, service] of services.entries()) {
		if (jobs[index]?.kind === 'unloaded') await system.agents.install(service);
	}
	const undo: (() => Promise<void>)[] = [];
	try {
		for (const [index, service] of services.entries()) {
			signal.throwIfAborted();
			if (jobs[index]?.kind === 'unloaded') {
				if ((await system.agents.bootstrap(service)) === 'started')
					undo.push(() => system.agents.bootout(service));
			}
			await waitForReady({
				pair,
				service,
				signal,
				async getPid(): Promise<number | null> {
					const status = await system.agents.inspect(service);
					assertOwnAgent(status);
					return launchedPid(status);
				},
			});
		}
		await claimMappings({ pair, mappings, undo, signal });
	} catch (error) {
		await cleanUp(undo);
		throw error;
	}
}

export async function runForegroundPair(
	pair: PairLifecycle,
	options: {
		readonly noServe: boolean;
		readonly signal: AbortSignal;
		readonly onReady: () => void;
	},
): Promise<void> {
	const { system, services } = pair;
	const { signal } = options;
	const mappings = options.noServe ? [] : pair.mappings;
	await preflightStart(pair, [], mappings);
	const undo: (() => Promise<void>)[] = [];
	const children: PairChild[] = [];
	const stopping = Promise.withResolvers<void>();
	const onAbort = (): void => stopping.resolve();
	signal.addEventListener('abort', onAbort, { once: true });
	try {
		for (const service of services) {
			signal.throwIfAborted();
			const child = system.startChild(service);
			children.push(child);
			undo.push(child.stop);
			await waitForReady({
				pair,
				service,
				signal,
				getPid(): Promise<number | null> {
					if (child.pid === undefined || children.some((process) => process.exited()))
						throw new Error(`Foreground pair exited while starting ${service.label}.`);
					return Promise.resolve(child.pid);
				},
			});
		}
		await claimMappings({ pair, mappings, undo, signal });
		options.onReady();
		if (!signal.aborted)
			await Promise.race([stopping.promise, ...children.map((child) => child.finished)]);
		if (!signal.aborted) throw new Error('A foreground service exited unexpectedly.');
	} finally {
		signal.removeEventListener('abort', onAbort);
		await cleanUp(undo);
	}
}

export async function stopPair(pair: PairLifecycle): Promise<void> {
	const { system, services, mappings } = pair;
	const jobs = await inspectPairAgents(pair);
	// A different service may use the same local target as this pair's settings.
	const inspections = await Promise.allSettled([
		Promise.all(
			services.map(async (service, index): Promise<string | null> => {
				const listeners = await system.listeners(service.port);
				return reservedPorts.has(service.port) ||
					listeners.some((pid) => pid !== launchedPid(jobs[index]))
					? `http://127.0.0.1:${service.port}`
					: null;
			}),
		),
		readServeStatus(system.run, mappings),
	]);
	const [ports, serve] = inspections;
	const canInspectMappings = ports.status === 'fulfilled' && serve.status === 'fulfilled';
	if (
		canInspectMappings &&
		serve.value.some(
			(status) =>
				status.kind === 'own' &&
				(ports.value.includes(status.target) || reservedPorts.has(status.port)),
		)
	)
		throw new PairRefusal('An exact HTTPS target is in use by a different local service.');
	let failed = !canInspectMappings;
	for (const service of services.toReversed()) {
		try {
			await system.agents.bootout(service);
		} catch {
			failed = true;
		}
	}
	for (const mapping of mappings) {
		if (
			!canInspectMappings ||
			ports.value.includes(mapping.target) ||
			reservedPorts.has(mapping.port)
		)
			continue;
		try {
			await changeServe(system.run, mapping, 'release');
		} catch {
			failed = true;
		}
	}
	if (failed) throw new Error('Pair stop was incomplete. Inspect status before retrying.');
}
