import { useCallback, useEffect, useRef, useState } from 'react';
import type { z } from 'zod';

import {
	consumeComposerNdjsonStream,
	DEFAULT_COMPOSER_STREAM_TIMEOUT_MS,
	defaultComposerTimerAdapter,
	type ComposerStreamError,
	type ComposerStreamPhase,
	type ComposerStreamSource,
	type ComposerTimerAdapter,
	type ComposerViewValidationResult,
	type NdjsonStreamAssembler,
	type NdjsonStreamBudgets,
} from './stream-compiler';

export interface UseComposerStreamOptions<TView, TFrame, TPartial = TView> {
	readonly orgKey: string;
	readonly frameSchema: z.ZodType<TFrame>;
	readonly createAssembler: () => NdjsonStreamAssembler<TView, TFrame, TPartial>;
	readonly validateView: (candidate: unknown) => ComposerViewValidationResult<TView>;
	readonly openStream: (prompt: string, signal: AbortSignal) => Promise<ComposerStreamSource>;
	readonly classifyViewPhase?: (view: TView) => 'ready' | 'clarified';
	readonly onViewProgress?: (partial: TPartial) => void;
	readonly onViewComplete?: (view: TView) => void;
	readonly onViewError?: (error: ComposerStreamError) => void;
	readonly budgets?: NdjsonStreamBudgets;
	readonly timeoutMs?: number;
	readonly timer?: ComposerTimerAdapter;
}

export interface UseComposerStreamState<TView, TPartial = TView> {
	readonly phase: ComposerStreamPhase;
	readonly view: TView | null;
	readonly partialView: TPartial | null;
	readonly error: ComposerStreamError | null;
	readonly lastPrompt: string | null;
	readonly setLocalView: (view: TView) => void;
	readonly submitPrompt: (prompt: string) => void;
	readonly retry: () => void;
	readonly dismiss: () => void;
}

interface ScopedStreamState<TView, TPartial> {
	readonly orgKey: string;
	readonly phase: ComposerStreamPhase;
	readonly view: TView | null;
	readonly partialView: TPartial | null;
	readonly error: ComposerStreamError | null;
	readonly lastPrompt: string | null;
}

function createIdleStreamState<TView, TPartial>(
	orgKey: string,
): ScopedStreamState<TView, TPartial> {
	return {
		orgKey,
		phase: 'idle',
		view: null,
		partialView: null,
		error: null,
		lastPrompt: null,
	};
}

export function useComposerStream<TView, TFrame, TPartial = TView>(
	options: UseComposerStreamOptions<TView, TFrame, TPartial>,
): UseComposerStreamState<TView, TPartial> {
	const {
		orgKey,
		frameSchema,
		createAssembler,
		validateView,
		openStream,
		classifyViewPhase,
		onViewProgress,
		onViewComplete,
		onViewError,
		budgets,
		timeoutMs,
		timer,
	} = options;

	const [scopedState, setScopedState] = useState<ScopedStreamState<TView, TPartial>>(() =>
		createIdleStreamState<TView, TPartial>(orgKey),
	);

	const controllerRef = useRef<AbortController | null>(null);
	const cancelTimeoutRef = useRef<(() => void) | null>(null);
	const generationRef = useRef(0);

	const clearActiveTimeout = useCallback((): void => {
		cancelTimeoutRef.current?.();
		cancelTimeoutRef.current = null;
	}, []);

	const cancelActive = useCallback((): void => {
		generationRef.current += 1;
		clearActiveTimeout();
		controllerRef.current?.abort();
		controllerRef.current = null;
	}, [clearActiveTimeout]);

	useEffect(
		() => (): void => {
			cancelActive();
		},
		[orgKey, cancelActive],
	);

	if (scopedState.orgKey !== orgKey) {
		setScopedState(createIdleStreamState<TView, TPartial>(orgKey));
	}
	const activeState =
		scopedState.orgKey === orgKey ? scopedState : createIdleStreamState<TView, TPartial>(orgKey);

	const dismiss = useCallback((): void => {
		cancelActive();
		setScopedState(createIdleStreamState<TView, TPartial>(orgKey));
	}, [cancelActive, orgKey]);

	const setLocalView = useCallback(
		(candidate: TView): void => {
			cancelActive();
			const validated = validateView(candidate);
			if (validated.kind === 'rejected') {
				const validationError: ComposerStreamError = {
					code: 'validation-rejected',
					message: 'The local view did not match the Switchboard schema.',
					retryable: false,
					issues: validated.issues,
				};
				setScopedState({
					orgKey,
					phase: 'invalid-fallback',
					view: null,
					partialView: null,
					error: validationError,
					lastPrompt: null,
				});
				onViewError?.(validationError);
				return;
			}
			setScopedState({
				orgKey,
				phase: 'local-ready',
				view: validated.view,
				partialView: null,
				error: null,
				lastPrompt: null,
			});
		},
		[cancelActive, onViewError, orgKey, validateView],
	);

	const submitPrompt = useCallback(
		(rawPrompt: string): void => {
			const trimmed = rawPrompt.trim();
			if (trimmed.length === 0) {
				return;
			}
			cancelActive();
			const generation = generationRef.current;
			const controller = new AbortController();
			controllerRef.current = controller;

			setScopedState({
				orgKey,
				phase: 'streaming',
				view: null,
				partialView: null,
				error: null,
				lastPrompt: trimmed,
			});

			const effectiveTimeoutMs = timeoutMs ?? DEFAULT_COMPOSER_STREAM_TIMEOUT_MS;
			const activeTimer = timer ?? defaultComposerTimerAdapter;
			let timedOut = false;
			let resolveTimeout: (() => void) | null = null;
			const timeoutPromise = new Promise<'timeout'>((resolve) => {
				resolveTimeout = (): void => {
					resolve('timeout');
				};
			});

			const cancelTimeout = activeTimer.scheduleTimeout(() => {
				if (generationRef.current !== generation || controller.signal.aborted) {
					return;
				}
				timedOut = true;
				controller.abort();
				resolveTimeout?.();
			}, effectiveTimeoutMs);
			cancelTimeoutRef.current = cancelTimeout;

			const noOpTimer: ComposerTimerAdapter = {
				scheduleTimeout: () => (): void => {},
			};

			const transitionToError = (streamError: ComposerStreamError): void => {
				if (generationRef.current !== generation) {
					return;
				}
				setScopedState({
					orgKey,
					phase: 'invalid-fallback',
					view: null,
					partialView: null,
					error: streamError,
					lastPrompt: trimmed,
				});
				onViewError?.(streamError);
			};

			const transitionToTimeoutFallback = (): void => {
				transitionToError({
					code: 'timeout',
					message: `Composer stream timed out after ${String(effectiveTimeoutMs)}ms.`,
					retryable: true,
				});
			};

			const run = async (): Promise<void> => {
				try {
					const openOutcome = await Promise.race([
						openStream(trimmed, controller.signal).then((stream) => ({
							kind: 'opened' as const,
							stream,
						})),
						timeoutPromise.then(() => ({ kind: 'timeout' as const })),
					]);
					if (generationRef.current !== generation) {
						return;
					}
					if (openOutcome.kind === 'timeout' || timedOut) {
						transitionToTimeoutFallback();
						return;
					}
					if (controller.signal.aborted) {
						return;
					}
					const consumed = await consumeComposerNdjsonStream({
						stream: openOutcome.stream,
						frameSchema,
						createAssembler,
						validateView,
						...(budgets === undefined ? {} : { budgets }),
						signal: controller.signal,
						timeoutMs: effectiveTimeoutMs,
						timer: noOpTimer,
						onProgress: (progressView) => {
							if (generationRef.current === generation && !controller.signal.aborted) {
								setScopedState((prev) =>
									prev.orgKey === orgKey ? { ...prev, partialView: progressView } : prev,
								);
								onViewProgress?.(progressView);
							}
						},
					});
					if (generationRef.current !== generation) {
						return;
					}
					if (timedOut) {
						transitionToTimeoutFallback();
						return;
					}
					if (consumed.kind === 'aborted') {
						return;
					}
					if (consumed.kind === 'error') {
						transitionToError(consumed.error);
						return;
					}
					const phase = classifyViewPhase?.(consumed.view) ?? 'ready';
					setScopedState({
						orgKey,
						phase,
						view: consumed.view,
						partialView: null,
						error: null,
						lastPrompt: trimmed,
					});
					onViewComplete?.(consumed.view);
				} catch (caughtError) {
					if (generationRef.current !== generation) {
						return;
					}
					if (timedOut) {
						transitionToTimeoutFallback();
						return;
					}
					if (controller.signal.aborted) {
						return;
					}
					transitionToError({
						code: 'http-error',
						message:
							caughtError instanceof Error
								? caughtError.message
								: 'Composer request failed before streaming began.',
						retryable: true,
					});
				} finally {
					cancelTimeout();
					if (cancelTimeoutRef.current === cancelTimeout) {
						cancelTimeoutRef.current = null;
					}
				}
			};
			void run();
		},
		[
			budgets,
			cancelActive,
			classifyViewPhase,
			createAssembler,
			frameSchema,
			onViewComplete,
			onViewError,
			onViewProgress,
			openStream,
			orgKey,
			timeoutMs,
			timer,
			validateView,
		],
	);

	const retry = useCallback((): void => {
		if (activeState.lastPrompt !== null) {
			submitPrompt(activeState.lastPrompt);
		}
	}, [activeState.lastPrompt, submitPrompt]);

	return {
		phase: activeState.phase,
		view: activeState.view,
		partialView: activeState.partialView,
		error: activeState.error,
		lastPrompt: activeState.lastPrompt,
		setLocalView,
		submitPrompt,
		retry,
		dismiss,
	};
}
