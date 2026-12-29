import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import {
	isLoopbackListenHost,
	isStagingVerificationTailnetIssuer,
	matchMcpPortalMintPath,
	matchMcpSessionMintPath,
	matchPersonLinkTokenPath,
	personLinkMintBodyLimitBytes,
	privateResponseHeaders,
	signInClientIpv6SubnetBits,
	stagingVerificationOwnerSessionPath,
	trustedSignInClientAddressHeader,
} from '@agent-collaboration/sign-in-core';
import { getIPFromHeader } from '@better-auth/core/utils/ip';

import {
	createSocketCloseRegistry,
	watchClientDisconnect,
} from '#sign-in-host-node/client-disconnect-watch';
import { createNodeRequestObserver } from '#sign-in-host-node/node-request-observability';
import type { NodeSignInLogging } from '#sign-in-host-node/sign-in-logging';
import {
	isLoopbackSocketAddress,
	isTailscaleServeClientAddressPolicy,
	readTrustedClientAddress,
	type ClientAddressResult,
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
	readonly listenHost: string;
	readonly clientAddress: TrustedClientAddress;
	/**
	 * Aborts when the client disconnects before the response finished; the handler sees it as
	 * `request.signal`.
	 */
	readonly signal: AbortSignal;
}

/**
 * The most body bytes the listener holds for any request before the shared handler. Sign-in's
 * own forms and JSON bodies are a few kilobytes. Person-link and MCP mints share a 1 KiB limit.
 */
const signInRequestBodyLimitBytes = 1024 * 1024;

/** A request the listener can hand on, or why it answers itself. */
type ReceivedRequest =
	| { readonly kind: 'received'; readonly request: Request }
	/** The head names no path or trusted address the handler can serve. */
	| { readonly kind: 'invalid' }
	/** The listener answers this itself, before the handler; nothing more of the body is read. */
	| { readonly kind: 'refused'; readonly refusal: ListenerRefusal };

/**
 * Why the listener refuses a request itself: its body was declared, or streamed, past its route's
 * limit; or a mint sent more than one `Content-Type` line.
 */
type ListenerRefusal =
	| { readonly status: 413; readonly error: 'request-too-large' }
	| { readonly status: 415; readonly error: 'content-type-refused' };

const requestTooLarge = {
	status: 413,
	error: 'request-too-large',
} as const satisfies ListenerRefusal;

/**
 * A request: its head, then its body, bounded before anything else sees it. GET and HEAD carry no
 * body, so any bytes sent with one are discarded unread. Every other method's body is held only
 * up to its route's limit: a declared `Content-Length` past it is refused from the head, and a
 * streamed body is refused at the first chunk that crosses it. A mint POST that sent more than one
 * `Content-Type` line is refused from the head, as the shared route refuses a repeated type; one
 * carrying `Upgrade` is left to the route, whose Upgrade refusal comes first. Rate
 * admission, the CSRF and credential checks and every route run later, in the shared handler, on a
 * bounded body.
 */
async function receiveRequest(props: ReceiveRequestProps): Promise<ReceivedRequest> {
	const head = receiveRequestHead(props);
	if (head === null) return { kind: 'invalid' };
	if (head.method === 'GET' || head.method === 'HEAD') {
		props.request.resume();
		return {
			kind: 'received',
			request: new Request(head.url, {
				method: head.method,
				headers: head.headers,
				signal: props.signal,
			}),
		};
	}
	const mintPath =
		matchPersonLinkTokenPath(head.url.pathname) ?? matchMcpPortalMintPath(head.url.pathname);
	const limit = mintPath === null ? signInRequestBodyLimitBytes : personLinkMintBodyLimitBytes;
	const declared = props.request.headers['content-length'];
	if (declared !== undefined && Number(declared) > limit)
		return { kind: 'refused', refusal: requestTooLarge };
	if (
		mintPath?.kind === 'mint' &&
		head.method === 'POST' &&
		!head.headers.has('upgrade') &&
		sentMoreThanOneContentType(props.request)
	)
		return { kind: 'refused', refusal: { status: 415, error: 'content-type-refused' } };
	const body = await readBoundedBody(props.request, limit);
	if (body.kind === 'too-large') return { kind: 'refused', refusal: requestTooLarge };
	return {
		kind: 'received',
		request: new Request(head.url, {
			method: head.method,
			headers: head.headers,
			body: body.bytes,
			signal: props.signal,
		}),
	};
}

/**
 * Counts the body's bytes as they stream and stops reading, without buffering more, at the first
 * chunk past `limit`. A request that fails or closes before its body is whole rejects.
 */
function readBoundedBody(
	request: IncomingMessage,
	limit: number,
): Promise<
	| { readonly kind: 'read'; readonly bytes: Uint8Array<ArrayBuffer> }
	| { readonly kind: 'too-large' }
> {
	return new Promise((resolveBody, rejectBody): void => {
		const chunks: Buffer[] = [];
		let received = 0;
		function stopReading(): void {
			request.off('data', onData);
			request.off('end', onEnd);
			request.off('error', onFailure);
			request.off('close', onClose);
		}
		function onData(chunk: Buffer): void {
			received += chunk.length;
			if (received > limit) {
				stopReading();
				request.pause();
				resolveBody({ kind: 'too-large' });
				return;
			}
			chunks.push(chunk);
		}
		function onEnd(): void {
			stopReading();
			const bytes = new Uint8Array(received);
			let offset = 0;
			for (const chunk of chunks) {
				bytes.set(chunk, offset);
				offset += chunk.length;
			}
			resolveBody({ kind: 'read', bytes });
		}
		function onFailure(error: Error): void {
			stopReading();
			rejectBody(error);
		}
		function onClose(): void {
			stopReading();
			rejectBody(new Error('The request closed before its body ended'));
		}
		request.on('data', onData);
		request.once('end', onEnd);
		request.once('error', onFailure);
		request.once('close', onClose);
	});
}

/**
 * Whether the client sent more than one `Content-Type` line. Node keeps only the first in
 * `headers`, so a mint built from it would see one JSON type where the client sent two; the shared
 * route reads a repeated type as comma-joined and refuses it, and this keeps that refusal on Node.
 */
function sentMoreThanOneContentType(request: IncomingMessage): boolean {
	return (request.headersDistinct['content-type']?.length ?? 0) > 1;
}

/** The listener's own refusal, then the connection is closed: the rest is never read. */
function refuseUnreadRequest(props: {
	readonly request: IncomingMessage;
	readonly outgoing: ServerResponse;
	readonly refusal: ListenerRefusal;
}): void {
	props.outgoing
		.writeHead(props.refusal.status, {
			...privateResponseHeaders,
			'content-type': 'application/json',
			connection: 'close',
		})
		.end(JSON.stringify({ error: props.refusal.error }), (): void => {
			props.request.socket.destroy();
		});
}

function receiveRequestHead(props: ReceiveRequestProps): ReceivedRequestHead | null {
	const target = props.request.url ?? '/';
	if (!target.startsWith('/') || target.startsWith('//')) return null;
	const issuerUrl = new URL(target, props.issuer);
	const stagingVerificationRequest = issuerUrl.pathname === stagingVerificationOwnerSessionPath;
	const configuredIssuer = stagingVerificationRequest ? new URL(props.issuer) : undefined;
	const tailnetIssuer =
		configuredIssuer !== undefined && isStagingVerificationTailnetIssuer(configuredIssuer)
			? configuredIssuer
			: undefined;
	const address = readTrustedClientAddress({
		peerAddress: props.request.socket.remoteAddress,
		headers: props.request.headers,
		policy: props.clientAddress,
	});
	if (address.kind === 'unavailable' && tailnetIssuer === undefined) return null;
	const headers = new Headers();
	for (const [name, value] of Object.entries(props.request.headers)) {
		if (value === undefined || name === trustedSignInClientAddressHeader) continue;
		for (const item of typeof value === 'string' ? [value] : value) headers.append(name, item);
	}
	// Node keeps only the first of a repeated Authorization or Content-Type. On the staging
	// verification entry every line goes on, comma-joined as a Worker sees them, so the shared
	// decision refuses the ambiguity itself; a host that does not offer it still answers 404. The
	// machine session mint needs the same for Authorization; its repeated Content-Type is refused
	// before the body is read.
	const repeatableHeaders = stagingVerificationRequest
		? (['authorization', 'content-type'] as const)
		: matchMcpSessionMintPath(issuerUrl.pathname) === null
			? []
			: (['authorization'] as const);
	for (const name of repeatableHeaders) {
		const lines = props.request.headersDistinct[name] ?? [];
		if (lines.length < 2) continue;
		headers.delete(name);
		for (const line of lines) headers.append(name, line);
	}
	const normalizedAddress =
		address.kind === 'available'
			? getIPFromHeader(address.address, { ipv6Subnet: signInClientIpv6SubnetBits })
			: null;
	if (normalizedAddress !== null) headers.set(trustedSignInClientAddressHeader, normalizedAddress);
	const stagingOrigin = !stagingVerificationRequest
		? null
		: tailnetIssuer === undefined
			? directLoopbackOrigin(props.request)
			: tailscaleServeOrigin(props, tailnetIssuer, address);
	return {
		url: stagingVerificationRequest
			? stagingVerificationRequestUrl(stagingOrigin, issuerUrl, target)
			: issuerUrl,
		method: props.request.method ?? 'GET',
		headers,
	};
}

/**
 * The origin a staging verification request is given when it did not come straight to this
 * loopback listener. It is never a configured issuer, so the shared handler meets it with the
 * generic 404, exactly as a host that does not offer the entry does.
 */
const untrustedIngressOrigin = 'https://untrusted-ingress.invalid';
/** The characters a `Host` value of a name or address with a port may hold: nothing else parses. */
const plainHostPattern = /^[a-z0-9.-]+(?::\d{1,5})?$|^\[[0-9a-f:.]+\](?::\d{1,5})?$/iu;

function isProxyHeader(name: string): boolean {
	return (
		name === 'forwarded' ||
		name.startsWith('x-forwarded-') ||
		name === 'via' ||
		name === 'x-real-ip' ||
		name === 'true-client-ip'
	);
}

/**
 * The staging entry takes its origin from the listener's ingress checks. Carry the target's
 * path and query, including empty delimiters, without letting the target set an authority.
 */
function stagingVerificationRequestUrl(origin: string | null, issuerUrl: URL, target: string): URL {
	const derived = new URL(origin ?? untrustedIngressOrigin);
	derived.pathname = issuerUrl.pathname;
	const [targetBeforeFragment] = target.split('#', 1);
	derived.search = issuerUrl.search || (targetBeforeFragment?.includes('?') ? '?' : '');
	derived.hash = issuerUrl.hash || (target.includes('#') ? '#' : '');
	return derived;
}

/** Direct HTTP derives its origin from a single Host on a local socket with no proxy headers. */
function directLoopbackOrigin(request: IncomingMessage): string | null {
	if (
		!isLoopbackSocketAddress(request.socket.localAddress) ||
		!isLoopbackSocketAddress(request.socket.remoteAddress)
	)
		return null;
	if (Object.keys(request.headersDistinct).some(isProxyHeader)) return null;
	const hostLines = request.headersDistinct.host ?? [];
	const [host] = hostLines;
	if (hostLines.length !== 1 || host === undefined || !plainHostPattern.test(host)) return null;
	if (!URL.canParse(`http://${host}`)) return null;
	return new URL(`http://${host}`).origin;
}

/** TCP-backed Tailscale Serve supplies these fields after terminating tailnet TLS. */
function tailscaleServeOrigin(
	{ request, listenHost, clientAddress }: ReceiveRequestProps,
	issuer: URL,
	address: ClientAddressResult,
): string | null {
	const peer = request.socket.remoteAddress;
	if (
		!isLoopbackListenHost(listenHost) ||
		!isLoopbackSocketAddress(request.socket.localAddress) ||
		!isLoopbackSocketAddress(peer) ||
		!isTailscaleServeClientAddressPolicy(clientAddress) ||
		!clientAddress.peers.includes(peer) ||
		address.kind !== 'available'
	)
		return null;
	const distinct = request.headersDistinct;
	const host = distinct.host?.[0];
	const proto = distinct['x-forwarded-proto']?.[0];
	if (
		distinct.host?.length !== 1 ||
		host !== issuer.host ||
		distinct['x-forwarded-host']?.length !== 1 ||
		distinct['x-forwarded-host'][0] !== host ||
		distinct['x-forwarded-proto']?.length !== 1 ||
		proto !== 'https' ||
		distinct['x-forwarded-for']?.length !== 1 ||
		distinct['x-forwarded-for'][0] !== address.address ||
		distinct.forwarded !== undefined ||
		distinct.via !== undefined ||
		distinct['x-forwarded-port'] !== undefined
	)
		return null;
	return `${proto}://${host}`;
}

/**
 * Writes the handler's answer. A client that disconnected before the head is never written to:
 * the body is cancelled so its producer stops. One that disconnects mid-body cancels the body at
 * once, even while a read is pending, and the response is left unended on the closed socket.
 */
async function sendResponse(
	response: Response,
	outgoing: ServerResponse,
	signal: AbortSignal,
): Promise<void> {
	if (signal.aborted || outgoing.destroyed) {
		void response.body?.cancel().catch((): undefined => undefined);
		return;
	}
	const headers = Object.fromEntries(response.headers);
	const cookies = response.headers.getSetCookie();
	delete headers['set-cookie'];
	outgoing.writeHead(response.status, {
		...headers,
		...(cookies.length === 0 ? {} : { 'set-cookie': cookies }),
	});
	if (response.body !== null) await writeResponseBody(response.body, outgoing, signal);
	if (!signal.aborted && !outgoing.destroyed && !outgoing.writableEnded) outgoing.end();
}

/** Streams the body with backpressure, stopping and cancelling it as soon as the client is gone. */
async function writeResponseBody(
	body: NonNullable<Response['body']>,
	outgoing: ServerResponse,
	signal: AbortSignal,
): Promise<void> {
	const reader = body.getReader();
	let bodyEnded = false;
	// Settles a pending read at once on disconnect and runs the producer's cancel().
	const cancelOnAbort = (): void => {
		void reader.cancel().catch((): undefined => undefined);
	};
	signal.addEventListener('abort', cancelOnAbort, { once: true });
	try {
		while (!signal.aborted && !outgoing.destroyed) {
			const chunk = await reader.read();
			if (chunk.done) {
				bodyEnded = true;
				break;
			}
			if (signal.aborted || outgoing.destroyed) break;
			if (!outgoing.write(chunk.value) && !signal.aborted && !outgoing.destroyed)
				await waitUntilWritableOrClosed(outgoing, signal);
		}
	} finally {
		signal.removeEventListener('abort', cancelOnAbort);
		if (!bodyEnded && (signal.aborted || outgoing.destroyed))
			void reader.cancel().catch((): undefined => undefined);
		reader.releaseLock();
	}
}

/**
 * Waits out backpressure: resolves on `drain`, on `close`, or on the client-disconnect `signal`
 * (the write loop then sees it and stops), and rejects on `error`. The signal matters for a queued
 * pipelined response, which has no socket and so never drains or closes on its own. Every listener
 * it adds is removed when it settles.
 */
function waitUntilWritableOrClosed(outgoing: ServerResponse, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.resolve();
	return new Promise<void>((resolveWritable, rejectWritable): void => {
		function stopWaiting(): void {
			outgoing.off('drain', onWritableOrClosed);
			outgoing.off('error', onError);
			outgoing.off('close', onWritableOrClosed);
			signal.removeEventListener('abort', onWritableOrClosed);
		}
		function onWritableOrClosed(): void {
			stopWaiting();
			resolveWritable();
		}
		function onError(error: Error): void {
			stopWaiting();
			rejectWritable(error);
		}
		outgoing.once('drain', onWritableOrClosed);
		outgoing.once('error', onError);
		outgoing.once('close', onWritableOrClosed);
		signal.addEventListener('abort', onWritableOrClosed, { once: true });
	});
}

export async function startNodeSignInListener(props: {
	readonly hostname: string;
	readonly port: number;
	readonly issuer: string;
	readonly clientAddress: TrustedClientAddress;
	readonly handle: (request: Request) => Promise<Response>;
	readonly logging: NodeSignInLogging;
}): Promise<StartNodeSignInListenerResult> {
	// Sign-in serves no WebSocket: clients dial central themselves with a minted token. Node v26
	// hands a request upgraded only when this callback says so (`_http_server`: `req.upgrade =
	// method === 'CONNECT' || shouldUpgradeCallback(req)`), so every `Upgrade` request reaches the
	// shared handler as an ordinary request and gets its HTTP answer, never a 101.
	const registerSocketClose = createSocketCloseRegistry();
	const observeRequest = createNodeRequestObserver();
	const server = createServer(
		{ shouldUpgradeCallback: (): boolean => false },
		(request, outgoing): void => {
			// A client gone before its response finished aborts the handler's `request.signal` and
			// stops any body still streaming to it.
			const requestAbort = new AbortController();
			const releaseDisconnectWatch = watchClientDisconnect({
				outgoing,
				socket: request.socket,
				registerSocketClose,
				onDisconnect: (): void => requestAbort.abort(),
			});
			void (async (): Promise<void> => {
				try {
					const incoming = await receiveRequest({
						request,
						issuer: props.issuer,
						listenHost: props.hostname,
						clientAddress: props.clientAddress,
						signal: requestAbort.signal,
					});
					if (incoming.kind === 'refused') {
						refuseUnreadRequest({ request, outgoing, refusal: incoming.refusal });
						props.logging.log({ kind: 'request-completed', status: incoming.refusal.status });
						return;
					}
					let response: Response;
					if (incoming.kind === 'received') {
						const observation = observeRequest(incoming.request);
						response = observation.finish(await props.handle(incoming.request));
					} else {
						response = Response.json({ error: 'invalid-request' }, { status: 400 });
					}
					await sendResponse(response, outgoing, requestAbort.signal);
					props.logging.log({ kind: 'request-completed', status: response.status });
				} catch {
					// A failure caused by the client leaving (a body cut short, a handler that stopped on
					// `request.signal`) is not a transport fault, and there is no one left to answer.
					// A destroyed response, even a queued one that never emits `close`, releases its watch
					// here; the 503 releases on `finish`, or on disconnect if the client leaves first.
					if (requestAbort.signal.aborted || outgoing.destroyed) {
						outgoing.destroy();
						releaseDisconnectWatch();
						return;
					}
					props.logging.log({ kind: 'request-failed', reason: 'transport-error' });
					if (outgoing.headersSent) {
						outgoing.destroy();
						releaseDisconnectWatch();
					} else
						outgoing
							.writeHead(503, { ...privateResponseHeaders, 'content-type': 'application/json' })
							.end('{"error":"sign-in-unavailable"}');
				}
			})();
		},
	);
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
