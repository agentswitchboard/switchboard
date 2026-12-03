import type { Spec } from '@json-render/core';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
	consumeComposerJsonlStream,
	DEFAULT_COMPOSER_STREAM_TIMEOUT_MS,
	defaultComposerTimerAdapter,
	defaultClassifyComposerSpecPhase,
	type ComposerSpecValidationResult,
	type ComposerStreamError,
	type ComposerStreamPhase,
	type ComposerStreamSource,
	type ComposerTimerAdapter,
} from './stream-compiler';

export interface UseComposerStreamOptions {
	readonly orgKey: string;
	readonly validateSpec: (candidate: unknown) => ComposerSpecValidationResult;
	readonly openStream: (prompt: string, signal: AbortSignal) => Promise<ComposerStreamSource>;
	readonly classifySpecPhase?: (spec: Spec) => 'ready' | 'clarified';
	readonly onSpecComplete?: (spec: Spec) => void;
	readonly timeoutMs?: number;
	readonly timer?: ComposerTimerAdapter;
}

export interface UseComposerStreamState {
	readonly phase: ComposerStreamPhase;
	readonly spec: Spec | null;
	readonly error: ComposerStreamError | null;
	readonly lastPrompt: string | null;
	readonly setLocalSpec: (spec: Spec) => void;
	readonly submitPrompt: (prompt: string) => void;
	readonly retry: () => void;
	readonly dismiss: () => void;
}

interface ScopedStreamState {
	readonly orgKey: string;
	readonly phase: ComposerStreamPhase;
	readonly spec: Spec | null;
	readonly error: ComposerStreamError | null;
	readonly lastPrompt: string | null;
}

function createIdleStreamState(orgKey: string): ScopedStreamState {
	return {
		orgKey,
		phase: 'idle',
		spec: null,
		error: null,
		lastPrompt: null,
	};
}

export function useComposerStream(options: UseComposerStreamOptions): UseComposerStreamState {
	const { orgKey, validateSpec, openStream, classifySpecPhase, onSpecComplete, timeoutMs, timer } =
		options;

	const [scopedState, setScopedState] = useState<ScopedStreamState>(() =>
		createIdleStreamState(orgKey),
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
		setScopedState(createIdleStreamState(orgKey));
	}
	const activeState = scopedState.orgKey === orgKey ? scopedState : createIdleStreamState(orgKey);

	const dismiss = useCallback((): void => {
		cancelActive();
		setScopedState(createIdleStreamState(orgKey));
	}, [cancelActive, orgKey]);

	const setLocalSpec = useCallback(
		(candidate: Spec): void => {
			cancelActive();
			const validated = validateSpec(candidate);
			if (validated.kind === 'rejected') {
				setScopedState({
					orgKey,
					phase: 'invalid-fallback',
					spec: null,
					error: {
						code: 'validation-rejected',
						message: 'The local view did not match the Switchboard catalog.',
						retryable: false,
						issues: validated.issues,
					},
					lastPrompt: null,
				});
				return;
			}
			setScopedState({
				orgKey,
				phase: 'local-ready',
				spec: validated.spec,
				error: null,
				lastPrompt: null,
			});
		},
		[cancelActive, orgKey, validateSpec],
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

			setScopedState((prev) => ({
				orgKey,
				phase: 'streaming',
				spec: prev.orgKey === orgKey ? prev.spec : null,
				error: null,
				lastPrompt: trimmed,
			}));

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

			const transitionToTimeoutFallback = (): void => {
				if (generationRef.current !== generation) {
					return;
				}
				setScopedState({
					orgKey,
					phase: 'invalid-fallback',
					spec: null,
					error: {
						code: 'timeout',
						message: `Composer stream timed out after ${String(effectiveTimeoutMs)}ms.`,
						retryable: true,
					},
					lastPrompt: trimmed,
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
					const consumed = await consumeComposerJsonlStream({
						stream: openOutcome.stream,
						validateSpec,
						signal: controller.signal,
						timeoutMs: effectiveTimeoutMs,
						timer: noOpTimer,
						onProgress: (progressSpec) => {
							if (generationRef.current === generation && !controller.signal.aborted) {
								setScopedState((prev) =>
									prev.orgKey === orgKey ? { ...prev, spec: progressSpec } : prev,
								);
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
						setScopedState({
							orgKey,
							phase: 'invalid-fallback',
							spec: null,
							error: consumed.error,
							lastPrompt: trimmed,
						});
						return;
					}
					const classify = classifySpecPhase ?? defaultClassifyComposerSpecPhase;
					setScopedState({
						orgKey,
						phase: classify(consumed.spec),
						spec: consumed.spec,
						error: null,
						lastPrompt: trimmed,
					});
					onSpecComplete?.(consumed.spec);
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
					setScopedState({
						orgKey,
						phase: 'invalid-fallback',
						spec: null,
						error: {
							code: 'http-error',
							message:
								caughtError instanceof Error
									? caughtError.message
									: 'Composer request failed before streaming began.',
							retryable: true,
						},
						lastPrompt: trimmed,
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
			cancelActive,
			classifySpecPhase,
			onSpecComplete,
			openStream,
			orgKey,
			timeoutMs,
			timer,
			validateSpec,
		],
	);

	const retry = useCallback((): void => {
		if (activeState.lastPrompt !== null) {
			submitPrompt(activeState.lastPrompt);
		}
	}, [activeState.lastPrompt, submitPrompt]);

	return {
		phase: activeState.phase,
		spec: activeState.spec,
		error: activeState.error,
		lastPrompt: activeState.lastPrompt,
		setLocalSpec,
		submitPrompt,
		retry,
		dismiss,
	};
}
