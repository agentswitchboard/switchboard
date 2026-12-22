import { request as sendHttpRequest, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

import {
	personLinkSubprotocols,
	personLinkTokenAnswerSchema,
	personLinkTokenPath,
	signPersonLinkTokenProof,
	type PersonLinkClient,
	type PersonLinkSocket,
	type PersonLinkSocketEvent,
	type PersonLinkTokenAnswer,
} from '@agent-collaboration/sign-in-core';
import type { FleetCliSession } from '@agent-collaboration/sign-in-owner-cli';

import { webPersonProofCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';

/**
 * Test drivers for the mint-then-dial model: sign-in answers a POST to a surface's mint route
 * with `{ token, url }`, and the client dials central's own route at `url` itself, offering
 * `switchboard.v1` and `bearer.<token>`. These drive both halves the way the island and the CLI
 * do, and read what a browser or the CLI cannot: each answer's status and headers.
 */

/** One mint answer exactly as it reached the caller. */
export interface MintAnswer {
	readonly status: number;
	readonly headers: Headers;
	readonly body: unknown;
}

/** A header value, or several lines of it, or `null` to leave it out. */
type HeaderOverride = string | readonly string[] | null;

/**
 * One request by Node's own HTTP client, so exactly these header lines go out: `fetch` adds
 * `Sec-Fetch-Mode` (and may add Origin), which would change the variant under test.
 */
export function sendExactly(props: {
	readonly url: URL;
	readonly method: string;
	readonly headers: Readonly<Record<string, string | readonly string[]>>;
	readonly body: string | null;
}): Promise<MintAnswer> {
	return new Promise((resolveAnswer, rejectAnswer): void => {
		const outgoing = sendHttpRequest(props.url, {
			method: props.method,
			agent: false,
			headers: {
				...Object.fromEntries(
					Object.entries(props.headers).map(([name, value]) => [
						name,
						typeof value === 'string' ? value : [...value],
					]),
				),
				...(props.body === null ? {} : { 'content-length': String(Buffer.byteLength(props.body)) }),
			},
		});
		outgoing.once('response', (answer: IncomingMessage): void => {
			const chunks: Buffer[] = [];
			answer.on('data', (chunk: Buffer): void => {
				chunks.push(chunk);
			});
			answer.once('end', (): void => {
				const headers = new Headers();
				for (const [name, value] of Object.entries(answer.headersDistinct))
					for (const item of value ?? []) headers.append(name, item);
				const text = Buffer.concat(chunks).toString('utf8');
				let body: unknown = text;
				try {
					body = JSON.parse(text);
				} catch {
					body = text;
				}
				resolveAnswer({ status: answer.statusCode ?? 0, headers, body });
			});
		});
		outgoing.once('error', rejectAnswer);
		outgoing.end(props.body ?? undefined);
	});
}

/** The token answer of a 200 mint; anything else fails the case with what came. */
export function mintedToken(answer: MintAnswer): PersonLinkTokenAnswer {
	if (answer.status !== 200)
		throw new Error(`The mint answered ${String(answer.status)}: ${JSON.stringify(answer.body)}`);
	return personLinkTokenAnswerSchema.parse(answer.body);
}

/**
 * The web mint as the admin page's island sends it: same origin, the session cookie, the
 * issuer's Origin, `Sec-Fetch-Site: same-origin` and a JSON body. `headers` replaces any of
 * them (a `null` value omits it) to make a refused variant.
 */
export async function mintWebToken(props: {
	readonly issuer: string;
	readonly organizationId: string;
	readonly cookie: string;
	readonly body?: unknown;
	readonly headers?: Readonly<Record<string, HeaderOverride>>;
	readonly method?: string;
	/** The exact body text; omitted, the JSON of `body`. */
	readonly bodyText?: string;
}): Promise<MintAnswer> {
	const method = props.method ?? 'POST';
	return sendExactly({
		url: new URL(
			personLinkTokenPath({ organizationId: props.organizationId, client: 'web' }),
			props.issuer,
		),
		method,
		headers: withHeaderOverrides(
			{
				cookie: props.cookie,
				origin: new URL(props.issuer).origin,
				'sec-fetch-site': 'same-origin',
				'sec-fetch-mode': 'cors',
				'content-type': 'application/json',
			},
			props.headers,
		),
		body:
			method === 'GET' || method === 'HEAD'
				? null
				: (props.bodyText ?? JSON.stringify(props.body ?? {})),
	});
}

/**
 * The CLI mint as the owner CLI sends it: its person-fleet token and a fresh DPoP proof over this
 * POST and this exact URL, a JSON body, and no browser context. `headers` overrides as above;
 * `htu` signs the proof for another URL.
 */
interface DpopMintRequest {
	readonly issuer: string;
	readonly organizationId: string;
	readonly session: FleetCliSession;
	readonly nowMilliseconds: number;
	readonly nextId: () => string;
	readonly body?: unknown;
	readonly headers?: Readonly<Record<string, HeaderOverride>>;
	readonly htu?: string;
	/** A proof signed earlier, to replay it. */
	readonly proof?: string;
}
type DpopMintAnswer = MintAnswer & { readonly proof: string };

export function mintCliToken(props: DpopMintRequest): Promise<DpopMintAnswer> {
	return mintWithDpop('cli', props);
}

export function mintTuiGatewayToken(
	props: Omit<DpopMintRequest, 'body'> & {
		readonly targetMachineId: string;
		readonly previousAttempt?: 'not-opened';
	},
): Promise<DpopMintAnswer> {
	const { targetMachineId, previousAttempt, ...request } = props;
	return mintWithDpop('tui-gateway', { ...request, body: { targetMachineId, previousAttempt } });
}

async function mintWithDpop(
	client: 'cli' | 'tui-gateway',
	props: DpopMintRequest,
): Promise<DpopMintAnswer> {
	const url = new URL(
		personLinkTokenPath({ organizationId: props.organizationId, client }),
		props.issuer,
	);
	const proof =
		props.proof ??
		(await signPersonLinkTokenProof(webPersonProofCrypto, {
			key: props.session.key,
			htu: props.htu ?? url.toString(),
			jti: props.nextId(),
			issuedAtSeconds: Math.floor(props.nowMilliseconds / 1000),
			accessToken: props.session.accessToken,
		}));
	const answer = await sendExactly({
		url,
		method: 'POST',
		headers: withHeaderOverrides(
			{
				authorization: `DPoP ${props.session.accessToken}`,
				dpop: proof,
				'content-type': 'application/json',
			},
			props.headers,
		),
		body: JSON.stringify(props.body ?? {}),
	});
	return { ...answer, proof };
}

function withHeaderOverrides(
	base: Readonly<Record<string, string>>,
	overrides: Readonly<Record<string, HeaderOverride>> | undefined,
): Record<string, string | readonly string[]> {
	const headers: Record<string, string | readonly string[]> = { ...base };
	for (const [name, value] of Object.entries(overrides ?? {})) {
		if (value === null) delete headers[name];
		else headers[name] = value;
	}
	return headers;
}

/** One direct link to central, as a client holds it, with the close code central sends. */
export type DirectPersonLink =
	| {
			readonly kind: 'open';
			readonly socket: PersonLinkSocket;
			/** Settles with the close code once either side closes the link. */
			readonly closed: Promise<number>;
			readonly close: () => void;
	  }
	| { readonly kind: 'not-opened' };

/**
 * Dials central's route at `url` with the token as its subprotocol entry, through Node's own
 * WebSocket. `origin` sends that Origin (the web route requires exactly the issuer's; a browser
 * always sends one); null sends none, as the CLI does.
 */
export async function dialCentralPersonLink(props: {
	readonly url: string;
	readonly token: string;
	readonly origin: string | null;
}): Promise<DirectPersonLink> {
	// Node's WebSocket takes `{ protocols, headers }`; the DOM typing names only protocols.
	const constructed: unknown = Reflect.construct(WebSocket, [
		props.url,
		{
			protocols: [...personLinkSubprotocols(props.token)],
			...(props.origin === null ? {} : { headers: { origin: props.origin } }),
		},
	]);
	if (!(constructed instanceof WebSocket)) return { kind: 'not-opened' };
	const socket = constructed;
	const events: PersonLinkSocketEvent[] = [];
	let closedEvent: PersonLinkSocketEvent | null = null;
	let waiting: ((event: PersonLinkSocketEvent) => void) | null = null;
	const closed = Promise.withResolvers<number>();
	const deliver = (event: PersonLinkSocketEvent): void => {
		if (waiting === null) {
			events.push(event);
			return;
		}
		const resolve = waiting;
		waiting = null;
		resolve(event);
	};
	socket.addEventListener('message', (message: MessageEvent): void => {
		if (typeof message.data === 'string') deliver({ kind: 'text', text: message.data });
	});
	const opened = await new Promise<boolean>((resolve): void => {
		socket.addEventListener('open', (): void => resolve(true), { once: true });
		socket.addEventListener('close', (): void => resolve(false), { once: true });
	});
	if (!opened) return { kind: 'not-opened' };
	socket.addEventListener('close', (event: CloseEvent): void => {
		closedEvent = { kind: 'closed', code: event.code };
		closed.resolve(event.code);
		deliver(closedEvent);
	});
	return {
		kind: 'open',
		closed: closed.promise,
		close: (): void => socket.close(1000),
		socket: {
			send: (text: string): void => socket.send(text),
			next: async (): Promise<PersonLinkSocketEvent> => {
				const queued = events.shift();
				if (queued !== undefined) return queued;
				if (closedEvent !== null) return closedEvent;
				return new Promise<PersonLinkSocketEvent>((resolve): void => {
					waiting = resolve;
				});
			},
		},
	};
}

/** What central answered one upgrade: its 101 (with the echoed subprotocol) or a refusal status. */
export interface CentralUpgradeAnswer {
	readonly status: number;
	readonly subprotocol: string | null;
	readonly bodyLength: number;
}

/**
 * One raw upgrade read by Node's HTTP/1.1 parser, so central's refusal status is seen (a
 * WebSocket client never exposes it). `protocols` replaces the offered entries; a 101's socket is
 * closed at once, so an admitted token is spent.
 */
export function centralUpgradeAnswer(props: {
	readonly url: string;
	readonly origin: string | null;
	readonly protocols: readonly string[] | null;
	readonly headers?: Readonly<Record<string, string>>;
	readonly method?: string;
}): Promise<CentralUpgradeAnswer> {
	const url = new URL(props.url);
	url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
	return new Promise((resolveAnswer, rejectAnswer): void => {
		const outgoing = sendHttpRequest(url, {
			method: props.method ?? 'GET',
			agent: false,
			headers: {
				connection: 'Upgrade',
				upgrade: 'websocket',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
				...(props.protocols === null
					? {}
					: { 'sec-websocket-protocol': props.protocols.join(', ') }),
				...(props.origin === null ? {} : { origin: props.origin }),
				...props.headers,
			},
		});
		outgoing.once('upgrade', (answer: IncomingMessage, socket: Duplex): void => {
			socket.destroy();
			resolveAnswer({
				status: 101,
				subprotocol: answer.headers['sec-websocket-protocol'] ?? null,
				bodyLength: 0,
			});
		});
		outgoing.once('response', (answer: IncomingMessage): void => {
			let length = 0;
			answer.on('data', (chunk: Buffer): void => {
				length += chunk.length;
			});
			answer.once('end', (): void => {
				resolveAnswer({ status: answer.statusCode ?? 0, subprotocol: null, bodyLength: length });
			});
		});
		outgoing.once('error', rejectAnswer);
		outgoing.end();
	});
}

/** One credential a person mints with: the browser's cookie, or the CLI's DPoP session. */
export type PersonLinkCredential =
	| { readonly kind: 'web'; readonly cookie: string }
	| { readonly kind: 'cli'; readonly session: FleetCliSession };

export function personLinkClientOf(credential: PersonLinkCredential): PersonLinkClient {
	return credential.kind;
}

/** Every mint and dial one open made, in order, for a case to compare. */
export interface DirectOpenTrace {
	readonly mints: readonly number[];
	readonly dials: readonly ('opened' | 'not-opened')[];
	/** The body of the mint that refused, when one did. */
	readonly refusal: unknown;
}

/**
 * Opens a person link the way the island and the CLI do: mint, dial; when the dial does not open,
 * mint once more saying so (`previousAttempt: 'not-opened'`) and dial once more. A refused mint
 * ends it.
 */
export async function openDirectPersonLink(props: {
	readonly issuer: string;
	readonly organizationId: string;
	readonly credential: PersonLinkCredential;
	readonly nowMilliseconds: () => number;
	readonly nextId: () => string;
}): Promise<{ readonly link: DirectPersonLink; readonly trace: DirectOpenTrace }> {
	const mints: number[] = [];
	const dials: ('opened' | 'not-opened')[] = [];
	let refusal: unknown = null;
	const mint = async (body: unknown): Promise<MintAnswer> =>
		props.credential.kind === 'web'
			? mintWebToken({
					issuer: props.issuer,
					organizationId: props.organizationId,
					cookie: props.credential.cookie,
					body,
				})
			: mintCliToken({
					issuer: props.issuer,
					organizationId: props.organizationId,
					session: props.credential.session,
					nowMilliseconds: props.nowMilliseconds(),
					nextId: props.nextId,
					body,
				});
	for (const body of [{}, { previousAttempt: 'not-opened' }]) {
		const answer = await mint(body);
		mints.push(answer.status);
		if (answer.status !== 200) {
			refusal = answer.body;
			break;
		}
		const { token, url } = mintedToken(answer);
		const link = await dialCentralPersonLink({
			url,
			token,
			origin: props.credential.kind === 'web' ? new URL(props.issuer).origin : null,
		});
		dials.push(link.kind === 'open' ? 'opened' : 'not-opened');
		if (link.kind === 'open') return { link, trace: { mints, dials, refusal } };
	}
	return { link: { kind: 'not-opened' }, trace: { mints, dials, refusal } };
}
