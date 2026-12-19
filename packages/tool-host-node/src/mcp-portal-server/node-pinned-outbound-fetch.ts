import { lookup } from 'node:dns/promises';
import type { IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIPv6, type LookupFunction } from 'node:net';

import type { ResolveHostAddresses } from '@agent-collaboration/tool-vault-core';

import type { NodeVaultOAuthOutboundPorts } from '#node-host/mcp-portal-server/node-vault-oauth-callback';

/**
 * Node outbound ports for the Vault's guarded dispatch. The guard resolves the pinned host and
 * checks every address first; this fetch then connects only to the first checked address (the
 * socket `lookup` never consults DNS again), with TLS still verified against the hostname. A
 * redirect is returned as-is: `node:https` never follows one.
 */
export const resolveHostAddressesWithNodeDns: ResolveHostAddresses = async (hostname) =>
	(await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

function pinnedLookup(address: string): LookupFunction {
	const family = isIPv6(address) ? 6 : 4;
	return (_hostname, options, callback) => {
		if (options.all === true) {
			callback(null, [{ address, family }]);
			return;
		}
		callback(null, address, family);
	};
}

function responseFromIncomingMessage(incoming: IncomingMessage): Response {
	const status = incoming.statusCode;
	if (status === undefined || !Number.isInteger(status) || status < 200 || status > 599) {
		throw new Error(`Invalid upstream HTTP status: ${String(status)}`);
	}
	const headers = new Headers();
	for (const [name, value] of Object.entries(incoming.headers)) {
		if (typeof value === 'string') headers.set(name, value);
	}
	if (status === 204 || status === 205 || status === 304) {
		incoming.resume();
		return new Response(null, { status, headers });
	}
	const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
		start(controller) {
			incoming.on('data', (chunk: Buffer) => {
				controller.enqueue(new Uint8Array(chunk));
				if ((controller.desiredSize ?? 0) <= 0) incoming.pause();
			});
			incoming.on('end', () => controller.close());
			incoming.on('error', (error) => controller.error(error));
		},
		pull() {
			incoming.resume();
		},
		cancel() {
			incoming.destroy();
		},
	});
	return new Response(body, { status, headers });
}

export const pinnedHttpsOutboundFetch: NodeVaultOAuthOutboundPorts['fetch'] = async (url, init) => {
	const target = new URL(url);
	const address = init.resolvedAddresses[0];
	if (address === undefined || target.protocol !== 'https:') {
		throw new Error('pinned outbound fetch needs an https URL and a checked address');
	}
	return await new Promise<Response>((resolve, reject) => {
		const outgoing = httpsRequest(
			{
				hostname: target.hostname,
				port: target.port === '' ? 443 : Number(target.port),
				path: `${target.pathname}${target.search}`,
				method: init.method,
				agent: false,
				headers:
					init.method === 'GET'
						? init.headers
						: { ...init.headers, 'content-length': String(Buffer.byteLength(init.body)) },
				servername: target.hostname,
				lookup: pinnedLookup(address),
				signal: init.signal,
			},
			(incoming) => {
				try {
					resolve(responseFromIncomingMessage(incoming));
				} catch (error) {
					incoming.destroy();
					reject(error);
				}
			},
		);
		outgoing.on('error', reject);
		outgoing.end(init.body);
	});
};
