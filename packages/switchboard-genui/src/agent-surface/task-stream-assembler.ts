import type { z } from 'zod';

import {
	consumeComposerNdjsonStream,
	defaultComposerTimerAdapter,
	DEFAULT_MAX_NDJSON_LINE_BYTES,
	DEFAULT_MAX_NDJSON_STREAM_BYTES,
	type ComposerStreamSource,
	type ComposerTimerAdapter,
	type FrameApplyResult,
	type NdjsonStreamAssembler,
} from '../composer/stream-compiler';
import type {
	AgentFieldFill,
	TaskStreamFrame,
	TaskStreamRootMode,
	TaskStreamViewAction,
} from './declarations/index';

export const DEFAULT_TASK_STREAM_TOTAL_TIMEOUT_MS = 60_000;
export const DEFAULT_TASK_STREAM_IDLE_TIMEOUT_MS = 15_000;
export const DEFAULT_TASK_STREAM_MAX_FRAMES = 256;
export const DEFAULT_TASK_STREAM_MAX_LINE_BYTES = DEFAULT_MAX_NDJSON_LINE_BYTES;
export const DEFAULT_TASK_STREAM_MAX_STREAM_BYTES = DEFAULT_MAX_NDJSON_STREAM_BYTES;

export interface IncomingTaskAnswer<
	CardKind extends string = string,
	Page extends string = string,
	Section = unknown,
	DrawerSize extends string = string,
> {
	readonly mode: TaskStreamRootMode;
	readonly drawerSize: DrawerSize | null;
	readonly replyText: string;
	readonly proposedCard: Omit<
		Extract<TaskStreamFrame<CardKind, Page, Section, DrawerSize>, { type: 'propose-card' }>,
		'type'
	> | null;
	readonly fills: readonly AgentFieldFill[];
	readonly sections: readonly Section[];
	readonly viewActions: readonly TaskStreamViewAction<Page>[];
}

export interface CompletedTaskAnswer<
	CardKind extends string = string,
	Page extends string = string,
	Section = unknown,
	DrawerSize extends string = string,
> extends IncomingTaskAnswer<CardKind, Page, Section, DrawerSize> {
	readonly complete: true;
}
export type ConsumeTaskStreamResult<
	CardKind extends string = string,
	Page extends string = string,
	Section = unknown,
	DrawerSize extends string = string,
> =
	| {
			readonly kind: 'complete';
			readonly answer: CompletedTaskAnswer<CardKind, Page, Section, DrawerSize>;
			readonly frameCount: number;
	  }
	| { readonly kind: 'aborted' }
	| {
			readonly kind: 'interrupted';
			readonly reason: 'stalled' | 'cut-off' | 'refused' | 'rate-limited';
			readonly message: string;
			readonly partialReplyText: string;
	  };

function malformed(message: string): FrameApplyResult<never> {
	return { ok: false, error: { code: 'invalid-frame', message, retryable: true } };
}

export function createTaskStreamAssembler<
	CardKind extends string,
	Page extends string,
	Section,
	DrawerSize extends string,
>(
	hasExistingDraft: boolean,
): NdjsonStreamAssembler<
	CompletedTaskAnswer<CardKind, Page, Section, DrawerSize>,
	TaskStreamFrame<CardKind, Page, Section, DrawerSize>,
	IncomingTaskAnswer<CardKind, Page, Section, DrawerSize>
> & {
	readonly completedAnswer: () => CompletedTaskAnswer<CardKind, Page, Section, DrawerSize> | null;
} {
	type Preview = IncomingTaskAnswer<CardKind, Page, Section, DrawerSize>;
	let preview: Preview | null = null;
	let done = false;
	const completedAnswer = (): CompletedTaskAnswer<CardKind, Page, Section, DrawerSize> | null =>
		done && preview !== null ? { ...preview, complete: true } : null;
	return {
		isDone: () => done,
		completedAnswer,
		buildFinalCandidate: completedAnswer,
		applyFrame(frame): FrameApplyResult<Preview> {
			if (done) return malformed('Received a frame after done.');
			if (frame.type === 'root') {
				if (preview !== null) return malformed('Received a duplicate root.');
				if ((frame.mode === 'detail-drawer') !== (frame.drawerSize !== null))
					return malformed('Unexpected drawer size for this mode.');
				preview = {
					mode: frame.mode,
					drawerSize: frame.drawerSize,
					replyText: '',
					proposedCard: null,
					fills: [],
					sections: [],
					viewActions: [],
				};
				return { ok: true, partialView: preview };
			}
			if (preview === null) return malformed('The first frame must be root.');
			if (preview.viewActions.length > 0 && frame.type !== 'view-action' && frame.type !== 'done')
				return malformed('Only view actions and done can follow a view action.');
			switch (frame.type) {
				case 'reply':
					if (preview.replyText.length + frame.textDelta.length > 4000)
						return malformed('Reply exceeds 4000 characters.');
					preview = { ...preview, replyText: preview.replyText + frame.textDelta };
					break;
				case 'propose-card':
					if (preview.proposedCard === null)
						preview = {
							...preview,
							proposedCard: {
								cardKind: frame.cardKind,
								targetRef: frame.targetRef,
								preparedActionId: frame.preparedActionId,
							},
						};
					break;
				case 'fill':
					if (!hasExistingDraft && preview.proposedCard === null)
						return malformed('A card must be proposed before its first fill.');
					if (preview.fills.length >= 20) return malformed('Too many fills.');
					preview = {
						...preview,
						fills: [...preview.fills, { fieldId: frame.fieldId, value: frame.value }],
					};
					break;
				case 'section':
					if (preview.sections.length >= 6) return malformed('Too many sections.');
					preview = { ...preview, sections: [...preview.sections, frame.section] };
					break;
				case 'view-action':
					if (preview.viewActions.length >= 4) return malformed('Too many view actions.');
					preview = { ...preview, viewActions: [...preview.viewActions, frame.action] };
					break;
				case 'done':
					done = true;
					return { ok: true, partialView: null, complete: true };
				default:
					frame satisfies never;
					return malformed('Unknown task frame.');
			}
			return { ok: true, partialView: preview };
		},
	};
}

export interface ConsumeTaskStreamOptions<
	CardKind extends string,
	Page extends string,
	Section,
	DrawerSize extends string,
> {
	readonly stream: ComposerStreamSource;
	readonly frameSchema: z.ZodType<TaskStreamFrame<CardKind, Page, Section, DrawerSize>>;
	readonly hasExistingDraft: boolean;
	readonly timer?: ComposerTimerAdapter;
	readonly signal?: AbortSignal;
	readonly onProgress?: (answer: IncomingTaskAnswer<CardKind, Page, Section, DrawerSize>) => void;
}

export async function consumeTaskStream<
	CardKind extends string,
	Page extends string,
	Section,
	DrawerSize extends string,
>(
	options: ConsumeTaskStreamOptions<CardKind, Page, Section, DrawerSize>,
): Promise<ConsumeTaskStreamResult<CardKind, Page, Section, DrawerSize>> {
	const assembler = createTaskStreamAssembler<CardKind, Page, Section, DrawerSize>(
		options.hasExistingDraft,
	);
	const timer = options.timer ?? defaultComposerTimerAdapter;
	const idle = new AbortController();
	const signal =
		options.signal === undefined ? idle.signal : AbortSignal.any([options.signal, idle.signal]);
	const armIdle = (): (() => void) =>
		timer.scheduleTimeout(() => idle.abort(), DEFAULT_TASK_STREAM_IDLE_TIMEOUT_MS);
	let cancelIdle = armIdle();
	let partialReplyText = '';
	try {
		const result = await consumeComposerNdjsonStream<
			CompletedTaskAnswer<CardKind, Page, Section, DrawerSize>,
			TaskStreamFrame<CardKind, Page, Section, DrawerSize>,
			IncomingTaskAnswer<CardKind, Page, Section, DrawerSize>
		>({
			stream: options.stream,
			frameSchema: options.frameSchema,
			signal,
			timer,
			timeoutMs: DEFAULT_TASK_STREAM_TOTAL_TIMEOUT_MS,
			budgets: {
				maxLineBytes: DEFAULT_TASK_STREAM_MAX_LINE_BYTES,
				maxStreamBytes: DEFAULT_TASK_STREAM_MAX_STREAM_BYTES,
				maxFrames: DEFAULT_TASK_STREAM_MAX_FRAMES,
			},
			createAssembler: () => ({
				...assembler,
				applyFrame(frame) {
					if (signal.aborted) return malformed('Answer retired.');
					const applied = assembler.applyFrame(frame);
					if (applied.ok) {
						// Only a validated frame extends the idle deadline. Bytes and blank lines do not.
						cancelIdle();
						cancelIdle = armIdle();
						if (applied.partialView !== null) {
							partialReplyText = applied.partialView.replyText;
							options.onProgress?.(applied.partialView);
						}
					}
					return applied;
				},
			}),
			validateView: () => {
				const view = assembler.completedAnswer();
				return view === null
					? { kind: 'rejected', issues: ['Missing done frame.'] }
					: { kind: 'valid', view };
			},
		});
		if (options.signal?.aborted) return { kind: 'aborted' };
		if (idle.signal.aborted || (result.kind === 'error' && result.error.code === 'timeout')) {
			return {
				kind: 'interrupted',
				reason: 'stalled',
				message: 'The reply timed out. Try again.',
				partialReplyText,
			};
		}
		switch (result.kind) {
			case 'complete':
				return { kind: 'complete', answer: result.view, frameCount: result.frameCount };
			case 'aborted':
				return result;
			case 'error':
				return {
					kind: 'interrupted',
					reason: 'cut-off',
					message: 'The reply was interrupted. Try again.',
					partialReplyText,
				};
		}
	} finally {
		cancelIdle();
	}
}
