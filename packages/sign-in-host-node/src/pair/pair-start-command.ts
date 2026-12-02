import {
	runForegroundPair,
	startBackgroundPair,
	type PairLifecycle,
} from '#sign-in-host-node/pair/pair-lifecycle';

type StartupSignal = 'SIGINT' | 'SIGTERM';

type PairStartResult =
	| { readonly kind: 'complete' }
	| { readonly kind: 'interrupted'; readonly exitCode: 130 | 143 };

export async function runPairStart(props: {
	readonly pair: PairLifecycle;
	readonly foreground: boolean;
	readonly noServe: boolean;
	readonly onReady: () => void;
	readonly watchSignals: (onSignal: (signal: StartupSignal) => void) => () => void;
}): Promise<PairStartResult> {
	const controller = new AbortController();
	let interrupted: PairStartResult | undefined;
	const unwatch = props.watchSignals((signal): void => {
		if (interrupted !== undefined) return;
		interrupted = { kind: 'interrupted', exitCode: signal === 'SIGINT' ? 130 : 143 };
		controller.abort();
	});
	const options = { signal: controller.signal, noServe: props.noServe };
	try {
		if (props.foreground) {
			await runForegroundPair(props.pair, { ...options, onReady: props.onReady });
		} else {
			await startBackgroundPair(props.pair, options);
			props.onReady();
		}
		return { kind: 'complete' };
	} catch (error) {
		if (interrupted !== undefined && error instanceof Error && error.name === 'AbortError')
			return interrupted;
		throw error;
	} finally {
		unwatch();
	}
}
