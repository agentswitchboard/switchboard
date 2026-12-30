import {
	isDialablePersonLinkUrl,
	personLinkSubprotocols,
	personLinkTokenAnswerSchema,
	personLinkTokenPath,
	type PersonLinkTokenAnswer,
	type PersonLinkTokenRequest,
} from '#sign-in-core/contracts/person-link-mint';
import type { PersonLinkConnection } from '#sign-in-core/pages/islands/organization-admin-calls';
import type { PersonLinkSocketEvent } from '#sign-in-core/person-link/person-link-calls';

/** `WebSocket.OPEN`, fixed by the WHATWG standard; read here so an injected constructor needs no statics. */
const webSocketOpenState = 1;

export function markStartup(name: string): void {
	if (typeof globalThis.performance?.mark === 'function') performance.mark('sb:' + name);
}

/** What the browser link needs from the page, injected so tests script sign-in and central. */
interface BufferedDial {
	readonly socket: BrowserLinkSocket & { readonly url: string };
	readonly take: () => readonly Event[] | null;
}
export interface PrebootPersonLink {
	readonly organizationId: string;
	readonly tokenResponsePromise: Promise<Response>;
	/** Only a validated answer whose preboot attempt was aborted resolves to null. */
	readonly socketAttemptPromise: Promise<BufferedDial | 'dial-failed' | 'invalid-answer' | null>;
	readonly abort: () => void;
}
export interface BrowserPersonLinkPorts {
	readonly consumePreboot?: (organizationId: string) => PrebootPersonLink | undefined;
	readonly openTimeoutMs?: number;
	readonly isVisible?: () => boolean;
	readonly setTimeout?: typeof globalThis.setTimeout;
	readonly clearTimeout?: typeof globalThis.clearTimeout;
	/** The page's own `fetch`: a same-origin POST carries the session cookie and the page's Origin. */
	readonly fetch: (input: string, init: RequestInit) => Promise<Response>;

	/** The page's `WebSocket` constructor. */
	readonly WebSocket: new (url: string, protocols: string[]) => BrowserLinkSocket;
}

/** The members of a DOM `WebSocket` the link uses, so a test can stand one in structurally. */
export interface BrowserLinkSocket {
	readonly readyState: number;
	send(text: string): void;
	close(code: number): void;
	addEventListener(type: 'message', listener: (message: Event) => void): void;
	addEventListener(
		type: 'open' | 'close',
		listener: (event: CloseEvent | Event) => void,
		options?: AddEventListenerOptions,
	): void;
}

/**
 * Opens the person link from the browser: mints a web person-link token at sign-in's
 * `/ws/web-token` (same origin, so the browser sends its session cookie and Origin there and
 * nowhere else), then dials central's own `/ws/web` from the answer with the token as a
 * subprotocol entry. Nothing is put in a query and no cookie goes to central. The token is dialled
 * only at exactly central's `/ws/web` for this organization, over `wss:` (or `ws:` on a loopback
 * host), with no credentials, query or fragment; a mint answering any other URL is `not-opened`
 * at once, with no recovery mint.
 *
 * A browser does not see a refused upgrade's status, so a link that does not open is reported
 * on one more mint (`previousAttempt: 'not-opened'`), which lets sign-in recover an organization
 * central forgot, and dialled once more. A mint that loses admission ends the session. Other refused
 * mints and a second failed dial are unavailable. Nothing retries again. The dial deadline ends on open. The frame router owns call deadlines.
 */
export async function openBrowserPersonLink(props: {
	readonly organizationId: string;
	readonly ports: BrowserPersonLinkPorts;
}): Promise<PersonLinkConnection> {
	const first = await mintAndDial(props, {});
	if (first.kind !== 'link-not-opened') return first.connection;
	const second = await mintAndDial(props, { previousAttempt: 'not-opened' });
	return second.kind === 'link-not-opened' ? { kind: 'not-opened' } : second.connection;
}

type MintAndDial =
	| { readonly kind: 'settled'; readonly connection: PersonLinkConnection }
	/** The mint answered a token, and the link dialled with it did not open. */
	| { readonly kind: 'link-not-opened' };

async function mintAndDial(
	props: { readonly organizationId: string; readonly ports: BrowserPersonLinkPorts },
	request: PersonLinkTokenRequest,
): Promise<MintAndDial> {
	if (props.ports.isVisible?.() === false)
		return { kind: 'settled', connection: { kind: 'not-opened' } };
	const pending =
		request.previousAttempt === undefined
			? props.ports.consumePreboot?.(props.organizationId)
			: undefined;
	const handoff = pending?.organizationId === props.organizationId ? pending : undefined;
	if (!handoff) pending?.abort();
	// The script clones the response for early validation. Wait for that clone
	// before consuming the original body, even if React wins the mint race.
	const buffered = await handoff?.socketAttemptPromise;
	const answer = await mintWebToken(props, request, handoff?.tokenResponsePromise);
	if (!answer || answer === 'signed-out') handoff?.abort();
	if (answer === 'signed-out') return { kind: 'settled', connection: { kind: 'signed-out' } };
	if (
		answer === null ||
		!isDialablePersonLinkUrl({
			url: answer.url,
			organizationId: props.organizationId,
			client: 'web',
		})
	) {
		handoff?.abort();
		return { kind: 'settled', connection: { kind: 'not-opened' } };
	}
	let attempt: BufferedDial | undefined;
	if (handoff) {
		if (buffered === null || buffered === 'dial-failed') {
			handoff.abort();
			return { kind: 'link-not-opened' };
		}
		if (buffered === 'invalid-answer' || !buffered || buffered.socket.url !== answer.url) {
			handoff.abort();
			return { kind: 'settled', connection: { kind: 'not-opened' } };
		}
		attempt = buffered;
	}
	if (props.ports.isVisible?.() === false) {
		handoff?.abort();
		return { kind: 'settled', connection: { kind: 'not-opened' } };
	}
	const connection = await dialCentral(answer, props.ports, attempt);
	return connection.kind === 'open' ? { kind: 'settled', connection } : { kind: 'link-not-opened' };
}

async function mintWebToken(
	props: { readonly organizationId: string; readonly ports: BrowserPersonLinkPorts },
	request: PersonLinkTokenRequest,
	early?: Promise<Response>,
): Promise<PersonLinkTokenAnswer | 'signed-out' | null> {
	try {
		const response = await (early ??
			props.ports.fetch(
				personLinkTokenPath({ organizationId: props.organizationId, client: 'web' }),
				{
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(request),
				},
			));
		if (response.status === 401 || response.status === 303 || response.type === 'opaqueredirect')
			return 'signed-out';
		if (response.status !== 200) return null;
		const parsed = personLinkTokenAnswerSchema.safeParse(await response.json());
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

/**
 * Text frames queue until the call client reads them, and the close is delivered with its code,
 * then repeated to every later read. One `close` listener is registered before the open is
 * awaited, so a close dispatched right after the open is kept rather than lost.
 */
async function dialCentral(
	answer: PersonLinkTokenAnswer,
	ports: BrowserPersonLinkPorts,
	attempt?: BufferedDial,
): Promise<PersonLinkConnection> {
	let socket: BrowserLinkSocket;
	try {
		if (attempt) socket = attempt.socket;
		else {
			markStartup('ws-dial-start');
			socket = new ports.WebSocket(answer.url, [...personLinkSubprotocols(answer.token)]);
		}
	} catch {
		return { kind: 'not-opened' };
	}
	const schedule = ports.setTimeout ?? globalThis.setTimeout;
	const cancel = ports.clearTimeout ?? globalThis.clearTimeout;
	function closeStalledSocket(code: number): void {
		try {
			socket.close(code);
		} catch {
			// The deadline already retired this socket, even if the browser cannot close it.
		}
	}
	const events: PersonLinkSocketEvent[] = [];
	let closedEvent: PersonLinkSocketEvent | null = null;
	let onClose: (() => void) | undefined;
	let waiting: ((event: PersonLinkSocketEvent) => void) | null = null;
	function deliver(event: PersonLinkSocketEvent): void {
		if (waiting === null) {
			events.push(event);
			return;
		}
		const resolve = waiting;
		waiting = null;
		resolve(event);
	}
	const opening = Promise.withResolvers<boolean>();
	const openTimer = schedule((): void => {
		cancel(openTimer);
		closedEvent = { kind: 'closed', code: 1006 };
		closeStalledSocket(1000);
		opening.resolve(false);
	}, ports.openTimeoutMs ?? 10_000);
	const receive = (message: Event): void => {
		if (!(message instanceof MessageEvent)) return;
		if (closedEvent === null)
			deliver({ kind: 'text', text: typeof message.data === 'string' ? message.data : '' });
	};
	const early = attempt?.take();
	if (
		early === null ||
		early?.some((event) => event.type === 'close') ||
		(attempt && socket.readyState > 1)
	) {
		cancel(openTimer);
		return { kind: 'not-opened' };
	}
	socket.addEventListener('message', receive);
	for (const event of early ?? []) {
		if (event.type === 'message') receive(event);
		if (event.type === 'open') {
			cancel(openTimer);
			opening.resolve(true);
		}
	}
	socket.addEventListener(
		'open',
		(): void => {
			cancel(openTimer);
			markStartup('ws-open');
			opening.resolve(true);
		},
		{ once: true },
	);
	socket.addEventListener('close', (closed: CloseEvent | Event): void => {
		if (closedEvent !== null) return;
		cancel(openTimer);
		opening.resolve(false);
		closedEvent = { kind: 'closed', code: closed instanceof CloseEvent ? closed.code : 1006 };
		deliver(closedEvent);
		onClose?.();
	});
	if (!(await opening.promise)) return { kind: 'not-opened' };
	return {
		kind: 'open',
		after: (delay, run) => {
			const timer = schedule(run, delay);
			return (): void => cancel(timer);
		},
		onClose: (listener) => {
			onClose = listener;
			if (closedEvent !== null) listener();
		},
		isOpen: (): boolean => closedEvent === null && socket.readyState === webSocketOpenState,
		close: (): void => {
			if (closedEvent !== null) return;
			closedEvent = { kind: 'closed', code: 1000 };
			deliver(closedEvent);
			closeStalledSocket(1000);
		},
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

/** A UUIDv7 from the browser's clock and randomness: 48-bit milliseconds, version, variant. */
export function mintBrowserUuidV7(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	let time = Date.now();
	for (let index = 5; index >= 0; index -= 1) {
		bytes[index] = time % 256;
		time = Math.floor(time / 256);
	}
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
