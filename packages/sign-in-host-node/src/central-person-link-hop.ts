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
 * body never reaches the client, and the hop ends central's answer and its request at once.
 * Rejects when central cannot be reached, or when the upgrade's signal aborts before central
 * answers (a fleet-call retry carries its run's deadline there). An upgrade whose signal already
 * aborted, or whose client already left while sign-in decided, rejects with no request started.
 */
export function openCentralPersonLinkHop(props: {
	readonly socketPath: string;
	readonly upstream: Request;
	readonly client: Duplex;
	readonly clientHead: Buffer;
}): Promise<CentralPersonLinkHop> {
	const address = new URL(props.upstream.url);
	const signal = props.upstream.signal;
	if (signal.aborted) return Promise.reject(abortReason(signal));
	if (props.client.destroyed)
		return Promise.reject(new Error('The client left before the person-link hop'));
	return new Promise<CentralPersonLinkHop>((resolveHop, rejectHop): void => {
		const outgoing = sendHttpRequest({
			socketPath: props.socketPath,
			path: `${address.pathname}${address.search}`,
			method: props.upstream.method,
			headers: Object.fromEntries(props.upstream.headers),
			agent: false,
		});
		// First, so any destroy below settles this hop instead of becoming an uncaught error.
		outgoing.on('error', (error: Error): void => {
			detach();
			rejectHop(error);
		});
		// A client that leaves before central answers takes the pending hop with it.
		function abandonHop(): void {
			outgoing.destroy();
		}
		function abortHop(): void {
			detach();
			outgoing.destroy();
			rejectHop(abortReason(signal));
		}
		function detach(): void {
			signal.removeEventListener('abort', abortHop);
			props.client.off('close', abandonHop);
		}
		props.client.once('close', abandonHop);
		signal.addEventListener('abort', abortHop, { once: true });
		outgoing.once(
			'upgrade',
			(answer: IncomingMessage, central: Duplex, centralHead: Buffer): void => {
				detach();
				props.client.write(switchingProtocolsHead(answer));
				if (centralHead.length > 0) props.client.write(centralHead);
				if (props.clientHead.length > 0) central.write(props.clientHead);
				joinPersonLinkSockets(props.client, central);
				resolveHop({ kind: 'piped' });
			},
		);
		outgoing.once('response', (answer: IncomingMessage): void => {
			detach();
			// Only the status is needed: an unread or unfinished body never keeps central's socket.
			answer.destroy();
			outgoing.destroy();
			resolveHop({ kind: 'refused', status: answer.statusCode ?? 502 });
		});
		outgoing.end();
	});
}

function abortReason(signal: AbortSignal): Error {
	return signal.reason instanceof Error
		? signal.reason
		: new Error('The person-link hop was aborted');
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
