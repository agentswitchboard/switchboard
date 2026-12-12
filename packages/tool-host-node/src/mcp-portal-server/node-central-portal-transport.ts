import { request as httpRequest } from 'node:http';

import type { CentralPortalFetch } from '@agent-collaboration/tool-vault-core';

/**
 * The Node Vault's private path to Central (program design §1, trust boundary 3): a Unix
 * socket, or loopback HTTP on this machine. Never a public or remote origin, so the private
 * `x-central-entry: private-mcp-portal` request cannot leave the host.
 */
export type NodeCentralPortalTarget =
	| { readonly kind: 'unix_socket'; readonly socketPath: string }
	| { readonly kind: 'loopback'; readonly origin: string };

const loopbackHostnames = new Set(['127.0.0.1', '[::1]', 'localhost']);

function loopbackOrigin(origin: string): URL {
	const url = new URL(origin);
	if (url.protocol !== 'http:' || !loopbackHostnames.has(url.hostname) || url.pathname !== '/') {
		throw new Error(
			'Central loopback origin must be http://127.0.0.1, http://[::1] or http://localhost',
		);
	}
	return url;
}

export function createNodeCentralPortalFetch(target: NodeCentralPortalTarget): CentralPortalFetch {
	const loopback = target.kind === 'loopback' ? loopbackOrigin(target.origin) : null;
	return async (request) => {
		const body = new Uint8Array(await request.arrayBuffer());
		const url = new URL(request.url);
		const headers: Record<string, string> = { 'content-length': String(body.byteLength) };
		request.headers.forEach((value, name) => {
			headers[name] = value;
		});
		return await new Promise<Response>((resolve, reject) => {
			const outgoing = httpRequest(
				{
					...(loopback === null
						? { socketPath: target.kind === 'unix_socket' ? target.socketPath : '' }
						: { hostname: loopback.hostname.replace(/^\[(.*)\]$/u, '$1'), port: loopback.port }),
					path: url.pathname,
					method: request.method,
					headers,
				},
				(incoming) => {
					const chunks: Buffer[] = [];
					incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
					incoming.on('error', reject);
					incoming.on('end', () => {
						const responseHeaders = new Headers();
						for (const [name, value] of Object.entries(incoming.headers)) {
							if (typeof value === 'string') responseHeaders.set(name, value);
						}
						resolve(
							new Response(new Uint8Array(Buffer.concat(chunks)), {
								status: incoming.statusCode ?? 502,
								headers: responseHeaders,
							}),
						);
					});
				},
			);
			outgoing.on('error', reject);
			outgoing.end(body);
		});
	};
}
