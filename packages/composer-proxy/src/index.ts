export {
	GOLDEN_30_INTENTS,
	type GoldenEvalCategory,
	type GoldenEvalIntent,
} from './eval/golden-30-intents.js';
export {
	formatComposerEvalMarkdown,
	runComposerEvalSuite,
	type ComposerEvalIntentResult,
	type ComposerEvalReport,
	type RunComposerEvalOptions,
} from './eval/run-eval.js';
export { buildComposerSystemPrompt, buildComposerUserPrompt } from './prompt-catalog.js';
export {
	buildUpstreamChatRequestBody,
	DEFAULT_COMPOSER_MAX_TOKENS,
	DEFAULT_COMPOSER_MODEL,
	DEFAULT_OPENROUTER_CHAT_URL,
	openValidatedPatchStreamFromUpstream,
	requestValidatedPatchesFromUpstream,
	resolveComposerModel,
	resolveComposerUpstreamUrl,
	type ComposerProxyEnv,
	type FetchLike,
	type RequestValidatedPatchesOptions,
	type UpstreamComposeFailure,
	type UpstreamComposeResult,
	type UpstreamErrorCode,
	type UpstreamStreamOpenResult,
} from './upstream-client.js';
export {
	default as composerProxyWorker,
	handleComposerProxyRequest,
	type ComposerProxyHandlerDeps,
	type ComposerProxyWorker,
} from './worker.js';
