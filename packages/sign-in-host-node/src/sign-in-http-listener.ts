import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

import {
	personLinkPathPrefix,
	signInClientIpv6SubnetBits,
	trustedSignInClientAddressHeader,
} from '@agent-collaboration/sign-in-core';
import type { SignInRequestEdge } from '@agent-collaboration/sign-in-core/better-auth';
import { getIPFromHeader } from '@better-auth/core/utils/ip';

import {
	createNodePersonLinkUpgrade,
	writeRawHttpResponse,
} from '#sign-in-host-node/person-link-upgrade';
import type { NodeSignInLogging } from '#sign-in-host-node/sign-in-logging';
import {
	readTrustedClientAddress,
	type TrustedClientAddress,
} from '#sign-in-host-node/trusted-client-address';

export interface NodeSignInListener {
	readonly address: URL;
	readonly close: () => Promise<void>;
}

export type StartNodeSignInListenerResult =
	| { readonly kind: 'started'; readonly listener: NodeSignInListener }
	| { readonly kind: 'unavailable'; readonly reason: 'listener-error' };

interface ReceivedRequestHead {
	readonly url: URL;
	readonly method: string;
	readonly headers: Headers;
}

interface ReceiveRequestProps {
	readonly request: IncomingMessage;
	readonly issuer: string;
	readonly clientAddress: TrustedClientAddress;
}

/** An ordinary request: its head, then its whole body for any method that carries one. */
async function receiveRequest(props: ReceiveRequestProps): Promise<Request | null> {
	const head = receiveRequestHead(props);
	if (head === null) return null;
	const chunks: Buffer[] = [];
	for await (const chunk of props.request)
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	return new Request(head.url, {
		method: head.method,
		headers: head.headers,
		...(['GET', 'HEAD'].includes(head.method) ? {} : { body: Buffer.concat(chunks) }),
	});
}

/**
 * An upgrade request: its head only. Node hands an upgrade's socket over at the end of the head,
 * so a body it announces is never read; waiting for one would hold the socket for bytes the
 * client need never send.
 */
function receiveUpgradeRequest(props: ReceiveRequestProps): Request | null {
	const head = receiveRequestHead(props);
	return head === null
		? null
		: new Request(head.url, { method: head.method, headers: head.headers });
}

function receiveRequestHead(props: ReceiveRequestProps): ReceivedRequestHead | null {
	const pathname = props.request.url ?? '/';
	if (!pathname.startsWith('/') || pathname.startsWith('//')) return null;
	const address = readTrustedClientAddress({
		peerAddress: props.request.socket.remoteAddress,
		headers: props.request.headers,
		policy: props.clientAddress,
	});
	if (address.kind === 'unavailable') return null;
	const headers = new Headers();
	for (const [name, value] of Object.entries(props.request.headers)) {
		if (value === undefined || name === trustedSignInClientAddressHeader) continue;
		for (const item of typeof value === 'string' ? [value] : value) headers.append(name, item);
	}
	const normalizedAddress = getIPFromHeader(address.address, {
		ipv6Subnet: signInClientIpv6SubnetBits,
	});
	if (normalizedAddress !== null) headers.set(trustedSignInClientAddressHeader, normalizedAddress);
	return {
		url: new URL(pathname, props.issuer),
		method: props.request.method ?? 'GET',
		headers,
	};
}

async function sendResponse(response: Response, outgoing: ServerResponse): Promise<void> {
	const headers = Object.fromEntries(response.headers);
	const cookies = response.headers.getSetCookie();
	delete headers['set-cookie'];
	outgoing.writeHead(response.status, {
		...headers,
		...(cookies.length === 0 ? {} : { 'set-cookie': cookies }),
	});
	if (response.body !== null)
		for await (const chunk of response.body) {
			if (!outgoing.write(chunk))
				await new Promise<void>((resolveDrain, rejectDrain) => {
					outgoing.once('drain', resolveDrain);
					outgoing.once('error', rejectDrain);
				});
		}
	outgoing.end();
}

function signInUnavailableResponse(): Response {
	return Response.json(
		{ error: 'sign-in-unavailable' },
		{ status: 503, headers: { 'cache-control': 'no-store' } },
	);
}

export async function startNodeSignInListener(props: {
	readonly hostname: string;
	readonly port: number;
	readonly issuer: string;
	readonly clientAddress: TrustedClientAddress;
	/** Central's private Unix socket, where an admitted person-link upgrade is carried. */
	readonly centralSocketPath: string;
	readonly handle: (request: Request, edge?: SignInRequestEdge) => Promise<Response>;
	readonly logging: NodeSignInLogging;
}): Promise<StartNodeSignInListenerResult> {
	// Every upgrade socket the listener holds, deciding or piped, so close() can end each one.
	const upgradeSockets = new Set<Duplex>();
	async function answerPersonLinkUpgrade(
		request: IncomingMessage,
		socket: Duplex,
		head: Buffer,
	): Promise<void> {
		const upgrade = createNodePersonLinkUpgrade({
			centralSocketPath: props.centralSocketPath,
			client: socket,
			head,
		});
		try {
			const incoming = receiveUpgradeRequest({
				request,
				issuer: props.issuer,
				clientAddress: props.clientAddress,
			});
			const resolution = upgrade.resolve(
				incoming === null
					? Response.json({ error: 'invalid-request' }, { status: 400 })
					: await props.handle(incoming, { forwardPersonLink: upgrade.forward }),
			);
			if (resolution.kind === 'answer') await writeRawHttpResponse(resolution.response, socket);
			props.logging.log({
				kind: 'request-completed',
				status: resolution.kind === 'piped' ? 101 : resolution.response.status,
			});
		} catch {
			props.logging.log({ kind: 'request-failed', reason: 'transport-error' });
			const resolution = upgrade.resolve(signInUnavailableResponse());
			if (resolution.kind === 'answer')
				await writeRawHttpResponse(resolution.response, socket).catch((): void => {
					socket.destroy();
				});
		}
	}
	const server = createServer((request, outgoing): void => {
		void (async (): Promise<void> => {
			try {
				const incoming = await receiveRequest({
					request,
					issuer: props.issuer,
					clientAddress: props.clientAddress,
				});
				const response =
					incoming === null
						? Response.json({ error: 'invalid-request' }, { status: 400 })
						: await props.handle(incoming);
				await sendResponse(response, outgoing);
				props.logging.log({ kind: 'request-completed', status: response.status });
			} catch {
				props.logging.log({ kind: 'request-failed', reason: 'transport-error' });
				if (outgoing.headersSent) outgoing.destroy();
				else
					outgoing
						.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' })
						.end('{"error":"sign-in-unavailable"}');
			}
		})();
	});
	// Only a person's link upgrades; any other upgrade is refused by dropping its socket.
	server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
		if (!(request.url ?? '').startsWith(personLinkPathPrefix)) {
			socket.destroy();
			return;
		}
		upgradeSockets.add(socket);
		socket.once('close', (): void => {
			upgradeSockets.delete(socket);
		});
		socket.on('error', (): void => {
			socket.destroy();
		});
		void answerPersonLinkUpgrade(request, socket, head);
	});
	try {
		await new Promise<void>((resolveListen, rejectListen) => {
			server.once('error', rejectListen);
			server.listen(props.port, props.hostname, resolveListen);
		});
		const address = server.address();
		if (address === null || typeof address === 'string') throw new Error('Missing TCP listener');
		props.logging.log({ kind: 'listener-started' });
		let closing: Promise<void> | undefined;
		return {
			kind: 'started',
			listener: {
				address: new URL(
					`http://${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${address.port}`,
				),
				close(): Promise<void> {
					closing ??= new Promise<void>((resolveClose) => {
						server.close(() => {
							props.logging.log({ kind: 'listener-stopped' });
							resolveClose();
						});
						server.closeAllConnections();
						// An upgraded socket is no longer the HTTP server's connection to close.
						for (const socket of upgradeSockets) socket.destroy();
					});
					return closing;
				},
			},
		};
	} catch {
		server.close();
		return { kind: 'unavailable', reason: 'listener-error' };
	}
}
