export class StartupAbortedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'StartupAbortedError';
	}
}

export class StartupCleanupError extends Error {
	readonly cleanupErrors: readonly Error[];
	readonly primaryError: unknown;

	constructor(label: string, cleanupErrors: readonly Error[], primaryError: unknown) {
		const details = cleanupErrors.map((entry) => entry.message).join('; ');
		super(`${label}: ${details}`);
		this.name = 'StartupCleanupError';
		this.cleanupErrors = cleanupErrors;
		this.primaryError = primaryError;
	}
}

export function normalizeUnknownError(error: unknown): Error {
	return error instanceof Error ? error : new Error(String(error));
}

export function combinePrimaryAndCleanupError(
	primaryError: unknown,
	cleanupError: unknown,
	label: string,
): AggregateError {
	return new AggregateError(
		[normalizeUnknownError(primaryError), normalizeUnknownError(cleanupError)],
		label,
	);
}

/**
 * Runs a resource close/dispose followed by directory removal without swallowing either failure.
 * Throws `AggregateError` when both fail so neither error is dropped.
 */
export async function closeAndRemoveDirectory(props: {
	readonly close: () => Promise<void> | void;
	readonly removeDirectory: () => Promise<void>;
	readonly bothFailedLabel: string;
}): Promise<void> {
	let closeError: unknown = null;
	try {
		await props.close();
	} catch (error) {
		closeError = error;
	}
	try {
		await props.removeDirectory();
	} catch (rmError) {
		if (closeError !== null)
			throw combinePrimaryAndCleanupError(closeError, rmError, props.bothFailedLabel);
		throw rmError;
	}
	if (closeError !== null) throw closeError;
}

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
		return Promise.reject(new StartupAbortedError(message));
	}
	return new Promise<Result>((resolve, reject) => {
		const onAbort = (): void => {
			void work.catch((): void => undefined);
			reject(new StartupAbortedError(message));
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

async function runStepsSequentially(
	steps: readonly (() => Promise<void>)[],
	index: number,
	collected: Error[],
): Promise<void> {
	const step = steps[index];
	if (step === undefined) return;
	try {
		await step();
	} catch (error) {
		collected.push(normalizeUnknownError(error));
	}
	await runStepsSequentially(steps, index + 1, collected);
}

/**
 * Runs every startup cleanup step sequentially even if an earlier step throws.
 * Throws `StartupCleanupError` if any cleanup step failed so teardown failures are never masked
 * by an expected abort; otherwise rethrows `primaryError`.
 */
export async function runStartupCleanup(
	steps: readonly (() => Promise<void>)[],
	primaryError: unknown,
	label: string,
): Promise<never> {
	const cleanupErrors: Error[] = [];
	await runStepsSequentially(steps, 0, cleanupErrors);
	if (cleanupErrors.length > 0) throw new StartupCleanupError(label, cleanupErrors, primaryError);
	throw primaryError;
}

/** Returns whether an OS process with `pid` currently exists (`false` on `ESRCH`). */
export function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH')
			return false;
		throw error;
	}
}
