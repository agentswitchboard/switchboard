import {
	useImperativeHandle,
	useCallback,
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

/** Publish a view's current handle during commit, including cleanup on replacement. */
export function usePublishedValue<Value>(
	value: Value,
	receive: ((value: Value) => void | (() => void)) | undefined,
): void {
	const attach = useCallback(
		(handle: Value | null) => {
			if (handle !== null) return receive?.(handle);
			return undefined;
		},
		[receive],
	);
	useImperativeHandle(attach, () => value, [value]);
}

/** Event subscriptions dispatch to handlers and have no renderable state. */
export const noSnapshot = (): null => null;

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
