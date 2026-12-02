import { z } from 'zod';

z.config({ jitless: true });

export { createSpecStreamCompiler, type Spec } from '@json-render/core';
export {
	buildLocalComposedSpec,
	consumeComposerJsonlStream,
	createValidatedJsonlStreamCompiler,
	DEFAULT_COMPOSER_STREAM_TIMEOUT_MS,
	defaultClassifyComposerSpecPhase,
	matchPromptToLocalIntent,
	parseStrictJsonPatchLine,
	RequestBar,
	resolveTrustedTargetById,
	TrustedDestructiveConfirmDialog,
	useComposerStream,
	type ComposerSpecValidationResult,
	type ComposerStreamError,
	type ComposerStreamErrorCode,
	type ComposerStreamPhase,
	type ComposerStreamSource,
	type ComposerTimerAdapter,
	type ConsumeComposerJsonlStreamOptions,
	type ConsumeComposerJsonlStreamResult,
	type LocalComposerIntent,
	type ParsedJsonPatchLine,
	type RequestBarProps,
	type RequestBarQuickChip,
	type SpecValidationResult,
	type StreamPushResult,
	type StrictJsonPatchLine,
	type TrustedDestructiveConfirmDialogProps,
	type TrustedDestructiveTarget,
	type TrustedTargetResolution,
	type UseComposerStreamOptions,
	type UseComposerStreamState,
	type ValidatedJsonlStreamCompiler,
} from './composer/index';
export {
	reduceProposalState,
	transitionProposalState,
	type EditableProposal,
	type ProposalEvent,
	type ProposalState,
	type ProposalTransitionResult,
} from './proposal-state';
