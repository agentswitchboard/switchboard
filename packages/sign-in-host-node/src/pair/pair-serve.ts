import { z } from 'zod';

import type { RunPairCommand } from '#sign-in-host-node/pair/pair-commands';
import {
	PairRefusal,
	parsePairJson,
	type PairSettings,
} from '#sign-in-host-node/pair/pair-settings';

const handlerSchema = z.looseObject({ Proxy: z.string().optional() });
const handlersSchema = z.looseObject({ Handlers: z.record(z.string(), handlerSchema) });
const portConfigSchema = z.looseObject({
	TCP: z.record(z.string(), z.looseObject({ HTTPS: z.boolean().optional() })).optional(),
	Web: z.record(z.string(), handlersSchema).optional(),
	AllowFunnel: z.record(z.string(), z.boolean()).optional(),
});
const serveStatusSchema = portConfigSchema.extend({
	Foreground: z.record(z.string(), portConfigSchema).optional(),
});

export interface ServeMapping {
	readonly host: string;
	readonly port: number;
	readonly target: string;
}

export type ServeStatus =
	| { readonly kind: 'unmapped'; readonly port: number }
	| { readonly kind: 'own'; readonly port: number; readonly target: string }
	| { readonly kind: 'foreign'; readonly port: number; readonly targets: readonly string[] };

export function pairMappings(settings: PairSettings): readonly ServeMapping[] {
	const { ports, machineName } = settings;
	return [
		{ host: machineName, port: ports.httpsSignIn, target: `http://127.0.0.1:${ports.signIn}` },
		{ host: machineName, port: ports.httpsCentral, target: `http://127.0.0.1:${ports.central}` },
	];
}

export async function readServeStatus(
	run: RunPairCommand,
	mappings: readonly ServeMapping[],
): Promise<readonly ServeStatus[]> {
	const result = await run('tailscale', ['serve', 'status', '--json']);
	if (result.kind !== 'returned' || result.code !== 0)
		throw new PairRefusal('Could not read Tailscale Serve status.');
	const status = serveStatusSchema.safeParse(parsePairJson(result.stdout));
	if (!status.success) throw new PairRefusal('Unrecognized Tailscale Serve status.');
	return mappings.map((mapping) => classifyMapping(status.data, mapping));
}

function classifyMapping(
	status: z.infer<typeof serveStatusSchema>,
	mapping: ServeMapping,
): ServeStatus {
	const { host, port, target } = mapping;
	const hostPort = `${host}:${port}`;
	const atPort = (name: string): boolean => name.endsWith(`:${port}`);
	const onPort = Object.entries(status.Web ?? {}).filter(([name]) => atPort(name));
	const tcp = status.TCP?.[port];
	const foreground = Object.values(status.Foreground ?? {}).some(
		(session) => session.TCP?.[port] !== undefined || Object.keys(session.Web ?? {}).some(atPort),
	);
	const funnel = Object.entries(status.AllowFunnel ?? {}).some(
		([name, allowed]) => atPort(name) && allowed,
	);
	if (!foreground && !funnel && tcp === undefined && onPort.length === 0)
		return { kind: 'unmapped', port };
	const ownHandlers = status.Web?.[hostPort]?.Handlers;
	const proxy = ownHandlers?.['/']?.Proxy;
	if (
		!foreground &&
		!funnel &&
		tcp?.HTTPS === true &&
		onPort.length === 1 &&
		ownHandlers !== undefined &&
		Object.keys(ownHandlers).length === 1 &&
		(proxy === target || proxy === `${target}/`)
	)
		return { kind: 'own', port, target };
	return {
		kind: 'foreign',
		port,
		targets: onPort.flatMap(([, web]) =>
			Object.values(web.Handlers).flatMap((handler) => handler.Proxy ?? []),
		),
	};
}

export async function preflightServe(
	run: RunPairCommand,
	mappings: readonly ServeMapping[],
): Promise<void> {
	const status = await readServeStatus(run, mappings);
	const conflict = status.find((mapping) => mapping.kind === 'foreign');
	if (conflict !== undefined)
		throw new PairRefusal(`Tailscale HTTPS port ${conflict.port} already has a different mapping.`);
}

export async function changeServe(
	run: RunPairCommand,
	mapping: ServeMapping,
	action: 'claim' | 'release',
): Promise<boolean> {
	const [current] = await readServeStatus(run, [mapping]);
	if (current === undefined) throw new Error('Missing Serve status.');
	if (action === 'claim' && current.kind === 'foreign')
		throw new PairRefusal(`Tailscale HTTPS port ${mapping.port} already has a different mapping.`);
	if (current.kind !== (action === 'claim' ? 'unmapped' : 'own')) return false;
	const flag = `--https=${mapping.port}`;
	const result = await run(
		'tailscale',
		action === 'claim' ? ['serve', '--bg', flag, mapping.target] : ['serve', flag, 'off'],
	);
	if (result.kind !== 'returned' || result.code !== 0)
		throw new Error(
			`Could not ${action} Tailscale HTTPS port ${mapping.port}. Inspect status before retrying.`,
		);
	return true;
}
