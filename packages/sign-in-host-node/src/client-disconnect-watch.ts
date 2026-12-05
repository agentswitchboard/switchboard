import type { ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

/** Subscribes to a socket's `close`; returns the release that unsubscribes. */
export type RegisterSocketClose = (socket: Socket, onSocketClose: () => void) => () => void;

/**
 * One `close` listener per socket, shared by every request in flight on it, so pipelining adds at
 * most one listener however deep it goes. The listener is removed when the socket's last request
 * releases, so an idle keep-alive socket carries none. A socket already destroyed is reported at
 * once.
 */
export function createSocketCloseRegistry(): RegisterSocketClose {
	const subscriptions = new WeakMap<
		Socket,
		{ readonly callbacks: Set<() => void>; readonly onClose: () => void }
	>();
	return (socket, onSocketClose): (() => void) => {
		if (socket.destroyed) {
			onSocketClose();
			return (): void => undefined;
		}
		let subscription = subscriptions.get(socket);
		if (subscription === undefined) {
			const callbacks = new Set<() => void>();
			const onClose = (): void => {
				subscriptions.delete(socket);
				for (const callback of [...callbacks]) callback();
				callbacks.clear();
			};
			subscription = { callbacks, onClose };
			subscriptions.set(socket, subscription);
			socket.once('close', onClose);
		}
		const active = subscription;
		active.callbacks.add(onSocketClose);
		return (): void => {
			active.callbacks.delete(onSocketClose);
			if (active.callbacks.size > 0 || subscriptions.get(socket) !== active) return;
			socket.off('close', active.onClose);
			subscriptions.delete(socket);
		};
	};
}

/**
 * Watches one response for its client leaving: the response or its socket closing before the
 * response finished calls `onDisconnect`. The watch lasts until `finish`, not until the handler
 * returns, because a response queued behind an earlier pipelined one is still unflushed after
 * `end()`. The socket hook covers that queued response, which emits no `close` of its own. Returns
 * an idempotent release; `finish` and a disconnect release it themselves.
 */
export function watchClientDisconnect(props: {
	readonly outgoing: ServerResponse;
	readonly socket: Socket;
	readonly registerSocketClose: RegisterSocketClose;
	readonly onDisconnect: () => void;
}): () => void {
	const { outgoing } = props;
	let released = false;
	let releaseSocketClose = (): void => undefined;
	function release(): void {
		if (released) return;
		released = true;
		outgoing.off('finish', release);
		outgoing.off('close', disconnect);
		releaseSocketClose();
	}
	function disconnect(): void {
		if (released) return;
		if (!outgoing.writableFinished) props.onDisconnect();
		release();
	}
	outgoing.once('finish', release);
	outgoing.once('close', disconnect);
	releaseSocketClose = props.registerSocketClose(props.socket, disconnect);
	return release;
}
