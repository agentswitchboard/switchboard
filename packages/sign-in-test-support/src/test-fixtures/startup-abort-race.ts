/**
 * Races an async startup step against an optional `AbortSignal`, detaching listeners cleanly
 * and swallowing late rejections from an already-aborted startup promise so no unhandled
 * rejection escapes during forced teardown.
 */
export function raceWithAbortSignal<Result>(
	work: Promise<Result>,
	signal: AbortSignal | undefined,
	message: string,
): Promise<Result> {
	if (signal === undefined) return work;
	if (signal.aborted) {
		void work.catch((): void => undefined);
		return Promise.reject(new Error(message));
	}
	return new Promise<Result>((resolve, reject) => {
		const onAbort = (): void => {
			void work.catch((): void => undefined);
			reject(new Error(message));
		};
		signal.addEventListener('abort', onAbort, { once: true });
		void work.then(
			(value) => {
				signal.removeEventListener('abort', onAbort);
				resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			},
		);
	});
}
