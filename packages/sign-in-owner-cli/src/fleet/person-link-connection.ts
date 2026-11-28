import type { PersonLinkSocket, PersonLinkSocketEvent } from '@agent-collaboration/sign-in-core';

/**
 * The CLI's person link: an open socket, or why none opened. A browser-style WebSocket does
 * not expose the refused upgrade's HTTP status, so a refusal and an unreachable sign-in are
 * one outcome; the command treats both as "no answer", which is safe to repeat.
 */
export type PersonLinkConnection =
	| {
			readonly kind: 'open';
			readonly socket: PersonLinkSocket;
			readonly close: () => void;
	  }
	| { readonly kind: 'not-opened' };

export type OpenPersonLink = (props: {
	readonly url: string;
	readonly headers: Readonly<Record<string, string>>;
}) => Promise<PersonLinkConnection>;

/**
 * Node's WebSocket sends the DPoP credential headers and no Origin, which is how sign-in's C8
 * route tells a command-line client from a browser.
 */
export const openNodePersonLink: OpenPersonLink = async (props) => {
	// Node's WebSocket takes `{ headers }` as its second argument; the DOM typing in this
	// package only names protocols, so the Node signature is reached through Reflect.
	const constructed: unknown = Reflect.construct(WebSocket, [
		props.url,
		{ headers: { ...props.headers } },
	]);
	if (!(constructed instanceof WebSocket)) return { kind: 'not-opened' };
	const socket = constructed;
	const events: PersonLinkSocketEvent[] = [];
	let waiting: ((event: PersonLinkSocketEvent) => void) | null = null;
	const deliver = (event: PersonLinkSocketEvent): void => {
		if (waiting === null) {
			events.push(event);
			return;
		}
		const resolve = waiting;
		waiting = null;
		resolve(event);
	};
	socket.addEventListener('message', (message: MessageEvent) => {
		if (typeof message.data === 'string') deliver({ kind: 'text', text: message.data });
	});
	const opened = await new Promise<boolean>((resolve) => {
		socket.addEventListener('open', () => resolve(true), { once: true });
		socket.addEventListener('close', () => resolve(false), { once: true });
	});
	socket.addEventListener('close', (closed: CloseEvent) =>
		deliver({ kind: 'closed', code: closed.code }),
	);
	if (!opened) return { kind: 'not-opened' };
	return {
		kind: 'open',
		close: (): void => socket.close(1000),
		socket: {
			send: (text: string): void => socket.send(text),
			next: async (): Promise<PersonLinkSocketEvent> => {
				const queued = events.shift();
				if (queued !== undefined) return queued;
				return new Promise<PersonLinkSocketEvent>((resolve) => {
					waiting = resolve;
				});
			},
		},
	};
};
