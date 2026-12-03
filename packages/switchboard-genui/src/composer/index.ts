export {
	buildLocalComposedSpec,
	matchPromptToLocalIntent,
	type LocalComposerIntent,
} from './local-fast-search';
export {
	RequestBar,
	type RequestBarProps,
	type RequestBarQuickChip,
	type SpecValidationResult,
} from './request-bar';
export {
	consumeComposerJsonlStream,
	createValidatedJsonlStreamCompiler,
	DEFAULT_COMPOSER_STREAM_TIMEOUT_MS,
	defaultClassifyComposerSpecPhase,
	parseStrictJsonPatchLine,
	type ComposerSpecValidationResult,
	type ComposerStreamError,
	type ComposerStreamErrorCode,
	type ComposerStreamPhase,
	type ComposerStreamSource,
	type ComposerTimerAdapter,
	type ConsumeComposerJsonlStreamOptions,
	type ConsumeComposerJsonlStreamResult,
	type ParsedJsonPatchLine,
	type StreamPushResult,
	type StrictJsonPatchLine,
	type ValidatedJsonlStreamCompiler,
} from './stream-compiler';
export {
	useComposerStream,
	type UseComposerStreamOptions,
	type UseComposerStreamState,
} from './use-composer-stream';
export {
	resolveTrustedTargetById,
	TrustedDestructiveConfirmDialog,
	type TrustedDestructiveConfirmDialogProps,
	type TrustedDestructiveTarget,
	type TrustedTargetResolution,
} from './trusted-destructive-dialog';
