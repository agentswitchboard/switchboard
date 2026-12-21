import { request as sendHttpRequest } from 'node:http';
import { isAbsolute } from 'node:path';
import { Readable } from 'node:stream';

import type { ComposerProxyTarget } from '@agent-collaboration/sign-in-core/better-auth';

function webBody(source: Readable): ReadableStream<Uint8Array> {
	const stream: unknown = Readable.toWeb(source);
	if (!(stream instanceof ReadableStream)) throw new TypeError('Expected a Web stream');
	return stream;
}

export function createComposerUnixTransport(
	socketPath: string,
): Extract<ComposerProxyTarget, { kind: 'http' }> {
	if (!isAbsolute(socketPath))
		throw new TypeError('Composer requires an absolute Unix socket path');
	return {
		kind: 'http',
		upstreamUrl: 'http://composer-proxy.internal/compose',
		async fetchImpl(request: Request): Promise<Response> {
			const url = new URL(request.url);
			const body = Buffer.from(await request.arrayBuffer());
			return new Promise<Response>((resolve, reject) => {
				const outgoing = sendHttpRequest(
					{
						socketPath,
						path: url.pathname + url.search,
						method: request.method,
						headers: Object.fromEntries(request.headers),
						signal: request.signal,
						agent: false,
					},
					(incoming) => {
						try {
							const headers = new Headers();
							for (const name of ['content-type', 'retry-after']) {
								const value = incoming.headers[name];
								if (typeof value === 'string') headers.set(name, value);
							}
							const status = incoming.statusCode ?? 502;
							const empty = [204, 205, 304].includes(status);
							if (empty) incoming.resume();
							resolve(new Response(empty ? null : webBody(incoming), { status, headers }));
						} catch (error) {
							incoming.destroy();
							reject(error);
						}
					},
				);
				outgoing.once('error', reject);
				outgoing.end(body);
			});
		},
	};
}
