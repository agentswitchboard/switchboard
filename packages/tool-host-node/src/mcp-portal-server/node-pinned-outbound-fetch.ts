import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIPv6, type LookupFunction } from 'node:net';

import type { OutboundFetch, ResolveHostAddresses } from '@agent-collaboration/tool-vault-core';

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

export const pinnedHttpsOutboundFetch: OutboundFetch = async (url, init) => {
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
				headers: { ...init.headers, 'content-length': String(Buffer.byteLength(init.body)) },
				servername: target.hostname,
				lookup: pinnedLookup(address),
				signal: init.signal,
			},
			(incoming) => {
				const headers = new Headers();
				for (const [name, value] of Object.entries(incoming.headers)) {
					if (typeof value === 'string') headers.set(name, value);
				}
				const body = new ReadableStream<Uint8Array>({
					start(controller) {
						incoming.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
						incoming.on('end', () => controller.close());
						incoming.on('error', (error) => controller.error(error));
					},
					cancel() {
						incoming.destroy();
					},
				});
				const status = incoming.statusCode ?? 502;
				resolve(new Response(status === 204 || status === 304 ? null : body, { status, headers }));
			},
		);
		outgoing.on('error', reject);
		outgoing.end(init.body);
	});
};
