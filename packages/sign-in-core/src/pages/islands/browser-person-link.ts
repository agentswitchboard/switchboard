import type { PersonLinkConnection } from '#sign-in-core/pages/islands/organization-admin-calls';
import type { PersonLinkSocketEvent } from '#sign-in-core/person-link/person-link-calls';
import { personLinkPathPrefix } from '#sign-in-core/person-link/person-link-route';

/** The person link's same-origin WebSocket address for one organization. */
export function personLinkAddress(props: {
	readonly pageOrigin: string;
	readonly organizationId: string;
}): string {
	const address = new URL(`${personLinkPathPrefix}${props.organizationId}`, props.pageOrigin);
	address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
	return address.toString();
}

/**
 * Opens the person link from the browser. The browser sends the session cookie and the page's
 * Origin on the upgrade itself, which is how sign-in's C8 route authenticates a browser; this
 * code holds no token. Text frames queue until the call client reads them, and the close is
 * delivered with its code, then repeated to every later read.
 */
export async function openBrowserPersonLink(address: string): Promise<PersonLinkConnection> {
	let socket: WebSocket;
	try {
		socket = new WebSocket(address);
	} catch {
		return { kind: 'not-opened' };
	}
	const events: PersonLinkSocketEvent[] = [];
	let closedEvent: PersonLinkSocketEvent | null = null;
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
	socket.addEventListener('message', (message: MessageEvent): void => {
		if (typeof message.data === 'string') deliver({ kind: 'text', text: message.data });
	});
	const opened = await new Promise<boolean>((resolve): void => {
		socket.addEventListener('open', (): void => resolve(true), { once: true });
		socket.addEventListener('close', (): void => resolve(false), { once: true });
	});
	if (!opened) return { kind: 'not-opened' };
	socket.addEventListener('close', (closed: CloseEvent): void => {
		closedEvent = { kind: 'closed', code: closed.code };
		deliver(closedEvent);
	});
	return {
		kind: 'open',
		isOpen: (): boolean => socket.readyState === WebSocket.OPEN,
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
