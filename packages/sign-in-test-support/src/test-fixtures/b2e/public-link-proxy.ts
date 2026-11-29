import {
	createServer,
	request as httpRequest,
	type IncomingMessage,
	type ServerResponse,
} from 'node:http';
import type { Duplex } from 'node:stream';

import {
	relayUpgrade,
	upgradeRequestHead,
} from '#sign-in-test-support/test-fixtures/person-link-upgrade-relay';

/** Which of central's public routes a client dialled, by the path it sent. */
export type PublicLinkRoute = 'web' | 'cli' | 'machine' | 'other';

/**
 * One upgrade a client sent to central's public routes through the proxy. The bearer is never
 * kept: only its decoded claims, and the subprotocol entries with the bearer's value removed.
 */
export interface PublicLinkPassage {
	readonly path: string;
	readonly route: PublicLinkRoute;
	/** Every `Origin` value the client sent, in order. */
	readonly origins: readonly string[];
	/** The offered subprotocol entries, the bearer shown as `bearer.<token>`. */
	readonly subprotocols: readonly string[];
	/** The JSON payload of the `bearer.<jwt>` entry, or null when there is none. */
	readonly bearerClaims: unknown;
	/** Central's answer status as the proxy relayed it; null until central answers. */
	status: number | null;
}

/** Where the proxy carries each request now: an empty restart may move it. */
export interface PublicLinkUpstream {
	readonly origin: URL;
	/** Prefixed to every path: `/public` in front of central's workerd bridge, `` for Tokio. */
	readonly pathPrefix: string;
}

export interface PublicLinkProxy {
	/** `ws://127.0.0.1:<port>`: the origin sign-in's mints answer and the pages' CSP name. */
	readonly webSocketOrigin: string;
	/** `http://127.0.0.1:<port>`, for a test's own plain requests. */
	readonly httpOrigin: string;
	readonly passages: readonly PublicLinkPassage[];
	/** The next passage `match` selects waits before reaching central until `release`. */
	readonly holdNext: (match: (passage: PublicLinkPassage) => boolean) => {
		readonly entered: Promise<void>;
		readonly release: () => void;
	};
	readonly close: () => Promise<void>;
}

function routeOf(path: string): PublicLinkRoute {
	const pathname = new URL(path, 'http://central.invalid').pathname;
	if (/^\/v1\/organizations\/[^/]+\/ws\/web$/u.test(pathname)) return 'web';
	if (/^\/v1\/organizations\/[^/]+\/ws\/cli$/u.test(pathname)) return 'cli';
	if (/^\/v1\/organizations\/[^/]+\/link$/u.test(pathname)) return 'machine';
	return 'other';
}

function subprotocolEntries(incoming: IncomingMessage): readonly string[] {
	const raw = incoming.headersDistinct['sec-websocket-protocol'] ?? [];
	return raw.flatMap((value) => value.split(',')).map((entry) => entry.trim());
}

function claimsOf(bearer: string | undefined): unknown {
	if (bearer === undefined) return null;
	try {
		return JSON.parse(Buffer.from(bearer.split('.')[1] ?? '', 'base64url').toString('utf8'));
	} catch {
		return null;
	}
}

/** The request's raw headers with `Host` naming the upstream, as a reverse proxy sends it. */
function upstreamHeaders(
	incoming: IncomingMessage,
	upstream: PublicLinkUpstream,
): (readonly [string, string])[] {
	const headers: (readonly [string, string])[] = [];
	for (let index = 0; index + 1 < incoming.rawHeaders.length; index += 2) {
		const name = incoming.rawHeaders[index] ?? '';
		if (name.toLowerCase() === 'host') continue;
		headers.push([name, incoming.rawHeaders[index + 1] ?? '']);
	}
	headers.unshift(['Host', upstream.origin.host]);
	return headers;
}

/**
 * B2e's stand-in for the network between clients and central's public routes: a loopback
 * listener with a stable origin in front of the central currently serving, so an empty restart
 * (a new Tokio port, a new workerd bridge) is invisible to sign-in's configuration. It carries
 * every request's bytes unchanged apart from the path prefix and `Host`, never answers for
 * central, and records each upgrade's route, Origin, bearer claims and central's status.
 */
export async function startPublicLinkProxy(props: {
	readonly upstream: () => PublicLinkUpstream;
}): Promise<PublicLinkProxy> {
	const passages: PublicLinkPassage[] = [];
	const holds: {
		readonly match: (passage: PublicLinkPassage) => boolean;
		readonly entered: () => void;
		readonly released: Promise<void>;
	}[] = [];
	const open = new Set<Duplex>();
	const server = createServer((incoming: IncomingMessage, outgoing: ServerResponse): void => {
		const upstream = props.upstream();
		const forwarded = httpRequest(
			{
				host: upstream.origin.hostname,
				port: Number(upstream.origin.port),
				method: incoming.method ?? 'GET',
				path: `${upstream.pathPrefix}${incoming.url ?? '/'}`,
				headers: Object.fromEntries(
					upstreamHeaders(incoming, upstream).map(([name, value]) => [name, value]),
				),
			},
			(reply: IncomingMessage): void => {
				outgoing.writeHead(reply.statusCode ?? 502, reply.headers);
				reply.pipe(outgoing);
			},
		);
		forwarded.once('error', (): void => {
			outgoing.destroy();
		});
		incoming.pipe(forwarded);
	});
	server.on('upgrade', (incoming: IncomingMessage, client: Duplex, head: Buffer): void => {
		const path = incoming.url ?? '/';
		const entries = subprotocolEntries(incoming);
		const bearer = entries.find((entry) => entry.startsWith('bearer.'))?.slice('bearer.'.length);
		const passage: PublicLinkPassage = {
			path,
			route: routeOf(path),
			origins: incoming.headersDistinct.origin ?? [],
			subprotocols: entries.map((entry) =>
				entry.startsWith('bearer.') ? 'bearer.<token>' : entry,
			),
			bearerClaims: claimsOf(bearer),
			status: null,
		};
		passages.push(passage);
		client.on('error', (): void => {
			client.destroy();
		});
		const index = holds.findIndex((hold) => hold.match(passage));
		const hold = index === -1 ? undefined : holds.splice(index, 1)[0];
		void (async (): Promise<void> => {
			if (hold !== undefined) {
				hold.entered();
				await hold.released;
			}
			if (client.destroyed) return;
			const upstream = props.upstream();
			relayUpgrade({
				target: { kind: 'origin', origin: upstream.origin },
				requestHead: upgradeRequestHead({
					method: incoming.method ?? 'GET',
					path: `${upstream.pathPrefix}${path}`,
					headers: upstreamHeaders(incoming, upstream),
				}),
				client,
				head,
				open,
				onUpstreamStatus: (status): void => {
					passage.status = status;
				},
			});
		})();
	});
	await new Promise<void>((resolveListen, rejectListen): void => {
		server.once('error', rejectListen);
		server.listen(0, '127.0.0.1', resolveListen);
	});
	const address = server.address();
	if (address === null || typeof address === 'string')
		throw new Error('Public link proxy has no TCP address');
	return {
		webSocketOrigin: `ws://127.0.0.1:${address.port}`,
		httpOrigin: `http://127.0.0.1:${address.port}`,
		passages,
		holdNext(match) {
			const entered = Promise.withResolvers<void>();
			const released = Promise.withResolvers<void>();
			holds.push({ match, entered: entered.resolve, released: released.promise });
			return { entered: entered.promise, release: released.resolve };
		},
		async close(): Promise<void> {
			for (const socket of open) socket.destroy();
			open.clear();
			server.closeAllConnections();
			await new Promise<void>((resolveClose): void => {
				server.close((): void => resolveClose());
			});
		},
	};
}
