import type { IncomingMessage } from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';

/** Where a relayed upgrade goes: a Unix socket, or a TCP listener's origin. */
export type UpgradeRelayTarget =
	| { readonly kind: 'socket'; readonly path: string }
	| { readonly kind: 'origin'; readonly origin: URL };

/** An upgrade's request line and headers, in the order they are to be written. */
export function upgradeRequestHead(props: {
	readonly method: string;
	readonly path: string;
	readonly headers: readonly (readonly [string, string])[];
}): string {
	const lines = [`${props.method} ${props.path} HTTP/1.1`];
	for (const [name, value] of props.headers) lines.push(`${name}: ${value}`);
	return `${lines.join('\r\n')}\r\n\r\n`;
}

/** The upgrade exactly as it was received: its request line and raw headers. */
export function receivedUpgradeHead(incoming: IncomingMessage): string {
	const headers: (readonly [string, string])[] = [];
	for (let index = 0; index + 1 < incoming.rawHeaders.length; index += 2)
		headers.push([incoming.rawHeaders[index] ?? '', incoming.rawHeaders[index + 1] ?? '']);
	return upgradeRequestHead({
		method: incoming.method ?? 'GET',
		path: incoming.url ?? '/',
		headers,
	});
}

/**
 * Carries one WebSocket upgrade on as raw bytes, as a reverse proxy does: `requestHead`, the
 * client's early bytes, then every byte both ways until either side closes. The far side's 101
 * or refusal and every frame reach the client unchanged; nothing here reads them.
 */
export function relayUpgrade(props: {
	readonly target: UpgradeRelayTarget;
	readonly requestHead: string;
	readonly client: Duplex;
	readonly head: Buffer;
	/** Every socket this relay holds, so its owner can end each one at close. */
	readonly open: Set<Duplex>;
	/** Told the far side's status code once its status line arrives; it changes no byte. */
	readonly onUpstreamStatus?: (status: number) => void;
}): void {
	const { client } = props;
	const upstream =
		props.target.kind === 'socket'
			? connect(props.target.path)
			: connect({ host: props.target.origin.hostname, port: Number(props.target.origin.port) });
	props.open.add(client);
	props.open.add(upstream);
	const closeBoth = (): void => {
		client.destroy();
		upstream.destroy();
		props.open.delete(client);
		props.open.delete(upstream);
	};
	if (props.onUpstreamStatus !== undefined) {
		const report = props.onUpstreamStatus;
		upstream.once('data', (chunk: Buffer): void => {
			const status = /^HTTP\/1\.1 (\d{3})/u.exec(chunk.toString('latin1'))?.[1];
			if (status !== undefined) report(Number(status));
		});
	}
	upstream.once('connect', (): void => {
		upstream.write(props.requestHead);
		if (props.head.length > 0) upstream.write(props.head);
		upstream.pipe(client);
		client.pipe(upstream);
	});
	upstream.once('error', closeBoth);
	client.once('error', closeBoth);
	upstream.once('close', closeBoth);
	client.once('close', closeBoth);
}
