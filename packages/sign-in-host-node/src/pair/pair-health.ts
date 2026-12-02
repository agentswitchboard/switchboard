import { randomBytes } from 'node:crypto';
import { request } from 'node:https';

import { fleetLoginDiscoveryResponseSchema } from '@agent-collaboration/sign-in-core/better-auth';
import { z } from 'zod';

import type { PairOrigins } from '#sign-in-host-node/pair/pair-settings';

type HealthCheck = 'fleet-login' | 'jwks' | 'machine-link' | 'web-link' | 'rp-id';
export type HealthResult =
	| { readonly check: HealthCheck; readonly kind: 'passed' }
	| { readonly check: HealthCheck; readonly kind: 'failed'; readonly detail: string };
export type HealthTarget =
	| {
			readonly kind: 'local';
			readonly organizationId: string;
			readonly machineName: string;
			readonly readPin: () => Promise<string | null>;
	  }
	| { readonly kind: 'remote' };

const webKeysSchema = z.looseObject({
	keys: z.array(z.looseObject({ kid: z.string().min(1), kty: z.string().min(1) })).min(1),
});
// Central validates the UUID syntax before refusing an unauthenticated upgrade.
const remoteProbeOrganization = '00000000-0000-7000-8000-000000000000';

export interface HealthTransport {
	readonly fetch: typeof fetch;
	readonly upgrade: (url: URL, origin: string) => Promise<number>;
}

export function probeWebSocketUpgrade(url: URL, origin: string): Promise<number> {
	return new Promise((resolve, reject) => {
		const connection = request(
			new URL(url.href.replace(/^wss:/u, 'https:')),
			{
				signal: AbortSignal.timeout(5000),
				headers: {
					Origin: origin,
					Connection: 'Upgrade',
					Upgrade: 'websocket',
					'Sec-WebSocket-Version': '13',
					'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
					'Sec-WebSocket-Protocol': 'switchboard.v1',
				},
			},
			(response): void => {
				response.destroy();
				resolve(response.statusCode ?? 0);
			},
		);
		connection.once('upgrade', (response, socket): void => {
			socket.destroy();
			resolve(response.statusCode ?? 101);
		});
		connection.once('error', reject);
		connection.end();
	});
}

async function observe(
	check: HealthCheck,
	action: () => Promise<string | null>,
): Promise<HealthResult> {
	try {
		const failure = await action();
		return failure === null
			? { check, kind: 'passed' }
			: { check, kind: 'failed', detail: failure };
	} catch {
		return { check, kind: 'failed', detail: 'No usable response.' };
	}
}

export async function checkPairHealth(props: {
	readonly origins: PairOrigins;
	readonly target: HealthTarget;
	readonly transport: HealthTransport;
}): Promise<readonly HealthResult[]> {
	const { origins, target, transport } = props;
	const read = (url: string): Promise<Response> =>
		transport.fetch(url, {
			redirect: 'manual',
			signal: AbortSignal.timeout(5000),
		});
	const org = target.kind === 'local' ? target.organizationId : remoteProbeOrganization;
	const checks = [
		observe('fleet-login', async (): Promise<string | null> => {
			const response = await read(`${origins.issuer}/.well-known/fleet-login`);
			if (response.status !== 200) return `Expected HTTP 200, got ${response.status}.`;
			const discovery = fleetLoginDiscoveryResponseSchema.safeParse(await response.json());
			return discovery.success && discovery.data.link_url === origins.linkUrlTemplate
				? null
				: 'Unexpected Fleet login link template.';
		}),
		observe('jwks', async (): Promise<string | null> => {
			const response = await read(`${origins.issuer}/api/auth/jwks`);
			if (response.status !== 200) return `Expected HTTP 200, got ${response.status}.`;
			return webKeysSchema.safeParse(await response.json()).success ? null : 'No usable key set.';
		}),
		observe('machine-link', async (): Promise<string | null> => {
			const response = await read(origins.linkUrlTemplate.replace('{organization_id}', org));
			await response.body?.cancel();
			return response.status === 426 ? null : `Expected HTTP 426, got ${response.status}.`;
		}),
		observe('web-link', async (): Promise<string | null> => {
			const url = new URL(`${origins.webSocketOrigin}/v1/organizations/${org}/ws/web`);
			const status = await transport.upgrade(url, origins.issuer);
			return status === 401 ? null : `Expected upgrade refusal HTTP 401, got ${status}.`;
		}),
	];
	if (target.kind === 'local')
		checks.push(
			observe('rp-id', async (): Promise<string | null> =>
				(await target.readPin())?.trim() === target.machineName
					? null
					: 'Passkey relying-party pin differs.',
			),
		);
	return Promise.all(checks);
}
