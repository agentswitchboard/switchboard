import {
	useImperativeHandle,
	useCallback,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
	type RefObject,
} from 'react';

export interface IslandStore<Value> {
	readonly subscribe: (listener: () => void) => () => void;
	readonly getSnapshot: () => Value;
	readonly publish: (next: Value) => void;
}

/** Start work only for a committed reader. Ignore a late answer after it disconnects. */
export function createIslandStore<Value>(
	initial: Value,
	connect?: (publish: (next: Value) => void) => () => void,
): IslandStore<Value> {
	let snapshot = initial;
	const listeners = new Set<() => void>();
	let disconnect: (() => void) | undefined;
	function publish(next: Value): void {
		if (Object.is(next, snapshot)) return;
		snapshot = next;
		for (const notify of listeners) notify();
	}
	return {
		publish,
		getSnapshot: () => snapshot,
		subscribe(listener) {
			listeners.add(listener);
			if (connect && listeners.size === 1) {
				let active = true;
				const stop = connect((next) => {
					if (active) publish(next);
				});
				disconnect = () => {
					active = false;
					stop();
				};
			}
			return () => {
				listeners.delete(listener);
				if (listeners.size === 0) {
					disconnect?.();
					disconnect = undefined;
				}
			};
		},
	};
}

export function createPageClock(now: () => number, intervalMs: number): IslandStore<number> {
	return createIslandStore(now(), (publish) => {
		const tick = (): void => publish(now());
		const onVisibility = (): void => {
			if (document.visibilityState === 'visible') tick();
		};
		tick();
		const timer = window.setInterval(tick, intervalMs);
		document.addEventListener('visibilitychange', onVisibility);
		return (): void => {
			window.clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisibility);
		};
	});
}

/** Publish the committed handle. Replacing the value must never withdraw the previous one first. */
export function usePublishedValue<Value>(
	value: Value,
	receive: ((value: Value) => void) | undefined,
): void {
	const attach = useCallback(
		(handle: Value | null): void => {
			if (handle !== null) receive?.(handle);
		},
		[receive],
	);
	useImperativeHandle(attach, () => value, [value]);
}

/** Event subscriptions dispatch to handlers and have no renderable state. */
export const noSnapshot = (): null => null;

export interface PagePublication<Value> {
	readonly subscribe: (listener: () => void) => () => void;
	readonly getSnapshot: () => Value | null;
	readonly publish: (owner: symbol, value: Value) => void;
	readonly release: (owner: symbol) => void;
}

/** A departing page may release only its own publication, even across a route handoff. */
export function createPagePublication<Value>(
	equal: (current: Value, next: Value) => boolean = Object.is,
): PagePublication<Value> {
	const store = createIslandStore<Value | null>(null);
	let owner: symbol | undefined;
	return {
		subscribe: store.subscribe,
		getSnapshot: store.getSnapshot,
		publish(token, next) {
			owner = token;
			const current = store.getSnapshot();
			if (current === null || !equal(current, next)) store.publish(next);
		},
		release(token) {
			if (owner !== token) return;
			owner = undefined;
			store.publish(null);
		},
	};
}

export function usePagePublication<Value>(
	target: PagePublication<Value> | null,
	value: Value | null,
): void {
	const store = value === null ? null : target;
	// The first committed value claims the slot. Keep its token through every subsequent update.
	const page = useMemo(() => {
		const owner = Symbol();
		return {
			publish: (next: Value | null): void => {
				if (next !== null) store?.publish(owner, next);
			},
			subscribe: () => (): void => store?.release(owner),
		};
	}, [store]);
	useSyncExternalStore(page.subscribe, noSnapshot, noSnapshot);
	usePublishedValue(value, page.publish);
}

export function useMountedRef(): RefObject<boolean> {
	const mounted = useRef(false);
	const subscribe = useCallback(() => {
		mounted.current = true;
		return (): void => {
			mounted.current = false;
		};
	}, []);
	useSyncExternalStore(subscribe, noSnapshot, noSnapshot);
	return mounted;
}

/** One dialog answers all waiting actions. Losing its consumer declines them all. */
export function useConfirmationQueue(): {
	readonly shown: boolean;
	readonly request: () => Promise<boolean>;
	readonly finish: (confirmed: boolean) => void;
} {
	const [queue] = useState(() => {
		const waiting: ((confirmed: boolean) => void)[] = [];
		let notify: (() => void) | undefined;
		function finish(confirmed: boolean): void {
			const pending = waiting.splice(0);
			notify?.();
			for (const resolve of pending) resolve(confirmed);
		}
		return {
			finish,
			request: (): Promise<boolean> =>
				new Promise((resolve) => {
					if (!notify) {
						resolve(false);
						return;
					}
					waiting.push(resolve);
					notify();
				}),
			subscribe: (listener: () => void) => {
				notify = listener;
				return () => {
					notify = undefined;
					finish(false);
				};
			},
			getSnapshot: () => waiting.length > 0,
		};
	});
	const shown = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
	return { shown, request: queue.request, finish: queue.finish };
}
