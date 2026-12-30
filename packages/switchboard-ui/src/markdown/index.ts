// Kept out of the root entry: Markdown rendering and the floating composer load only for
// screens that import `@agent-collaboration/switchboard-ui/markdown`.
export {
	beginComposeDraftSend,
	clearComposeDraftKeysForPerson,
	composeDraftSchema,
	composeDraftStorageKey,
	composeDraftTargetSchema,
	computeDraftBodyHash,
	computeDraftTargetKey,
	confirmComposeDraftSend,
	createComposeDraft,
	createComposeDraftStore,
	editComposeDraftMarkdown,
	parseStoredComposeDraft,
	pendingComposeWriteSchema,
	resolveComposeSendTarget,
	retargetComposeDraft,
	setComposeDraftUiState,
	type BoardThreadComposeTarget,
	type ComposeDraft,
	type ComposeDraftSendStart,
	type ComposeDraftEnumerableStorage,
	type ComposeDraftStorage,
	type ComposeDraftStore,
	type ComposeDraftTarget,
	type ComposeDraftUiState,
	type ComposeSendRequest,
	type ComposeSendTarget,
	type DirectNudgeComposeTarget,
	type PendingComposeWrite,
} from './compose-draft-store';
export {
	FloatingNudgeComposer,
	type ComposeSendStatus,
	type ComposeThreadOption,
	type FloatingNudgeComposerPlacement,
	type FloatingNudgeComposerProps,
	type NudgeRecipientLiveness,
} from './floating-nudge-composer';
export { MarkdownComposer, type MarkdownComposerProps } from './markdown-composer';
export { MarkdownView, type MarkdownViewProps } from './markdown-view';
