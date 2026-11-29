import { request as sendHttpRequest, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * What central answered one person-link upgrade on its Unix socket: it switched protocols and the
 * two sockets are now joined, or it refused with a status.
 */
export type CentralPersonLinkHop =
	| { readonly kind: 'piped' }
	| { readonly kind: 'refused'; readonly status: number };

/**
 * Carries the upgrade sign-in built (its method, path and headers, nothing else) to central over
 * the configured socket. On 101 it writes central's status line and headers to the client, joins
 * the sockets and carries any early bytes both ways. A non-101 answer is only its status: central's
 * body never reaches the client. Rejects when central cannot be reached, or when the upgrade's
 * signal aborts before central answers (a fleet-call retry carries its run's deadline there).
 */
export function openCentralPersonLinkHop(props: {
	readonly socketPath: string;
	readonly upstream: Request;
	readonly client: Duplex;
	readonly clientHead: Buffer;
}): Promise<CentralPersonLinkHop> {
	const address = new URL(props.upstream.url);
	return new Promise<CentralPersonLinkHop>((resolveHop, rejectHop): void => {
		const outgoing = sendHttpRequest({
			socketPath: props.socketPath,
			path: `${address.pathname}${address.search}`,
			method: props.upstream.method,
			headers: Object.fromEntries(props.upstream.headers),
			agent: false,
		});
		// A client that leaves before central answers takes the pending hop with it.
		const abandonHop = (): void => {
			outgoing.destroy();
		};
		props.client.once('close', abandonHop);
		const signal = props.upstream.signal;
		const abortHop = (): void => {
			props.client.off('close', abandonHop);
			outgoing.destroy();
			rejectHop(
				signal.reason instanceof Error
					? signal.reason
					: new Error('The person-link hop was aborted'),
			);
		};
		if (signal.aborted) {
			abortHop();
			return;
		}
		signal.addEventListener('abort', abortHop, { once: true });
		const settled = (): void => signal.removeEventListener('abort', abortHop);
		outgoing.once(
			'upgrade',
			(answer: IncomingMessage, central: Duplex, centralHead: Buffer): void => {
				settled();
				props.client.off('close', abandonHop);
				props.client.write(switchingProtocolsHead(answer));
				if (centralHead.length > 0) props.client.write(centralHead);
				if (props.clientHead.length > 0) central.write(props.clientHead);
				joinPersonLinkSockets(props.client, central);
				resolveHop({ kind: 'piped' });
			},
		);
		outgoing.once('response', (answer: IncomingMessage): void => {
			settled();
			props.client.off('close', abandonHop);
			answer.resume();
			resolveHop({ kind: 'refused', status: answer.statusCode ?? 502 });
		});
		outgoing.once('error', (error: Error): void => {
			settled();
			props.client.off('close', abandonHop);
			rejectHop(error);
		});
		outgoing.end();
	});
}

/** Central's own 101 status line and headers, byte for byte as it sent them. */
function switchingProtocolsHead(answer: IncomingMessage): string {
	const lines = [`HTTP/1.1 101 ${answer.statusMessage ?? 'Switching Protocols'}`];
	for (let index = 0; index + 1 < answer.rawHeaders.length; index += 2)
		lines.push(`${answer.rawHeaders[index]}: ${answer.rawHeaders[index + 1]}`);
	return `${lines.join('\r\n')}\r\n\r\n`;
}

/**
 * Pipes both ways. One side ending ends the other once its bytes are written; any close, error or
 * finished write then destroys both, so neither socket outlives the link.
 */
function joinPersonLinkSockets(client: Duplex, central: Duplex): void {
	const destroyBoth = (): void => {
		client.destroy();
		central.destroy();
	};
	if (client.destroyed || central.destroyed) {
		destroyBoth();
		return;
	}
	for (const socket of [client, central]) {
		socket.on('error', destroyBoth);
		socket.once('close', destroyBoth);
		socket.once('finish', destroyBoth);
	}
	central.pipe(client);
	client.pipe(central);
}
