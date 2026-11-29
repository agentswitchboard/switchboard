import type { PersonLinkSocket, PersonLinkSocketEvent } from '@agent-collaboration/sign-in-core';

/**
 * The CLI's person link: an open socket, or why none opened. A WebSocket does not expose a
 * refused upgrade's HTTP status, so a refusal and an unreachable central are one outcome; the
 * command treats both as "no answer", which is safe to repeat.
 */
export type PersonLinkConnection =
	| {
			readonly kind: 'open';
			readonly socket: PersonLinkSocket;
			readonly close: () => void;
	  }
	| { readonly kind: 'not-opened' };

/** Dials central's `/ws/cli` at `url`, offering exactly `protocols` and nothing else. */
export type OpenPersonLink = (props: {
	readonly url: string;
	readonly protocols: readonly [string, string];
}) => Promise<PersonLinkConnection>;

/**
 * Node's WebSocket (undici) dials central directly with only the two subprotocol entries: no
 * Origin, no credential header and no query, which is how central's `/ws/cli` tells the owner's
 * command line from a browser.
 */
export const openNodePersonLink: OpenPersonLink = async (props) => {
	const socket = new WebSocket(props.url, [...props.protocols]);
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
