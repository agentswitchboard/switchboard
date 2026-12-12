import type {
	ComposerViewValidationResult,
	FrameApplyResult,
	NdjsonStreamAssembler,
} from '@agent-collaboration/switchboard-genui';
import { z } from 'zod';

import {
	DetailDrawerSizeSchema,
	EditableProposalSectionSchema,
	SwitchboardComposedViewSchema,
	SwitchboardSectionSchema,
	type ClarifyChoicesSection,
	type EditableProposalSection,
	type SwitchboardComposedView,
	type SwitchboardProgressiveView,
	type SwitchboardReadOnlySection,
	type SwitchboardSection,
} from './switchboard-view-schemas';

z.config({ jitless: true });

export {
	approvalDecisionDeclaration,
	createWorkspaceDeclaration,
	removePasskeyDeclaration,
	SWITCHBOARD_CARD_DECLARATIONS,
	SwitchboardCardKindIdSchema,
	switchboardCardDeclarationRegistry,
	SwitchboardTaskStreamFrameSchema,
	type SwitchboardCardKindId,
	type SwitchboardTaskStreamFrame,
} from './card-declarations/index';
export {
	ALLOWED_PROVIDER_ENVELOPE_KEYS,
	SwitchboardTaskProviderEnvelopeSchema,
	SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA,
	type SwitchboardTaskProviderEnvelope,
	composeViewToProviderEnvelope,
	normalizeProviderEnvelopeToComposedView,
	normalizeProviderProposalToSection,
	projectStrictProviderJsonSchema,
	SWITCHBOARD_PROVIDER_JSON_SCHEMA,
	SwitchboardProviderEnvelopeSchema,
	SwitchboardProviderProposalSchema,
	type ProviderProposalNormalizationResult,
	type SwitchboardProviderEnvelope,
	type SwitchboardProviderProposal,
} from './provider-envelope';
export {
	ApprovalSummaryListSectionSchema,
	AgentLocationContextSchema,
	ComposerTaskRequestSchema,
	type AgentLocationContext,
	type ComposerTaskRequest,
	clampComposerContext,
	ClarifyChoiceSchema,
	ClarifyChoicesSectionSchema,
	ClarifyTargetKindSchema,
	ComposerDestinationSchema,
	ComposerProxyRequestSchema,
	ComposerViewerRoleSchema,
	DataTableSectionSchema,
	DestinationSchema,
	DetailDrawerSizeSchema,
	EditableProposalSectionSchema,
	KeyValueItemSchema,
	KeyValueListSectionSchema,
	KnownPasskeySummarySchema,
	KnownWorkspaceSummarySchema,
	MAX_CLARIFY_SUBTITLE_LENGTH,
	MAX_COMPOSER_CONTEXT_ITEMS,
	MAX_COMPOSER_KEY_VALUE_LENGTH,
	MAX_COMPOSER_LABEL_LENGTH,
	MAX_COMPOSER_PROMPT_LENGTH,
	MAX_COMPOSER_SUBTITLE_LENGTH,
	MAX_COMPOSER_TABLE_ROWS,
	MAX_COMPOSER_TITLE_LENGTH,
	ProposalPayloadSchema,
	StatusNoticeSectionSchema,
	SwitchboardClarifyViewSchema,
	SwitchboardComposedViewSchema,
	SwitchboardDetailDrawerViewSchema,
	SwitchboardProposeViewSchema,
	SwitchboardReadOnlySectionSchema,
	SwitchboardSectionSchema,
	SwitchboardShowViewSchema,
	TimelineEntrySchema,
	TimelineListSectionSchema,
	truncateComposerText,
	type ApprovalSummaryListSection,
	type ClarifyChoice,
	type ClarifyChoicesSection,
	type ClarifyTargetKind,
	type ComposerDestination,
	type ComposerProxyRequest,
	type ComposerViewerRole,
	type DataTableSection,
	type DetailDrawerSize,
	type EditableProposalSection,
	type KeyValueListSection,
	type KnownPasskeySummary,
	type KnownWorkspaceSummary,
	type StatusNoticeSection,
	type SwitchboardClarifyView,
	type SwitchboardComposedView,
	type SwitchboardDestination,
	type SwitchboardDetailDrawerView,
	type SwitchboardProgressiveView,
	type SwitchboardProposalPayload,
	type SwitchboardProposeView,
	type SwitchboardReadOnlySection,
	type SwitchboardSection,
	type SwitchboardShowView,
	type TimelineListSection,
} from './switchboard-view-schemas';

/**
 * Cached Draft-07 JSON Schema emitted from the canonical `SwitchboardComposedViewSchema`.
 */
export const SWITCHBOARD_COMPOSED_VIEW_JSON_SCHEMA: Readonly<Record<string, unknown>> =
	z.toJSONSchema(SwitchboardComposedViewSchema, { target: 'draft-7' });

export type SwitchboardComposedViewValidation =
	ComposerViewValidationResult<SwitchboardComposedView>;

function describeZodIssues(location: string, error: z.ZodError): readonly string[] {
	return error.issues.map((issue) => {
		const issuePath = issue.path.map(String).join('.');
		return `${location}${issuePath.length > 0 ? `.${issuePath}` : ''}: ${issue.message}`;
	});
}

export function validateSwitchboardComposedView(
	candidate: unknown,
): SwitchboardComposedViewValidation {
	const parsed = SwitchboardComposedViewSchema.safeParse(candidate);
	if (!parsed.success) {
		return { kind: 'rejected', issues: describeZodIssues('view', parsed.error) };
	}
	return { kind: 'valid', view: parsed.data };
}

/**
 * Typed NDJSON streaming wire protocol (`application/x-ndjson`) emitted by composer-proxy
 * and consumed progressively by `switchboard-genui`.
 * Canonical frame order: `root` -> `section`* -> (`escalate`?) -> `done`.
 */
export const SwitchboardStreamRootFrameSchema = z.strictObject({
	type: z.literal('root'),
	mode: z.enum(['show', 'clarify', 'propose', 'detail-drawer']),
	title: z.string().min(1).max(160),
	subtitle: z.string().max(240).nullable(),
	size: DetailDrawerSizeSchema.nullable(),
});

export const SwitchboardStreamSectionFrameSchema = z.strictObject({
	type: z.literal('section'),
	section: SwitchboardSectionSchema,
});

export const SwitchboardStreamEscalateFrameSchema = z.strictObject({
	type: z.literal('escalate'),
	proposal: EditableProposalSectionSchema,
});

export const SwitchboardStreamDoneFrameSchema = z.strictObject({
	type: z.literal('done'),
});

export const SwitchboardStreamFrameSchema = z.discriminatedUnion('type', [
	SwitchboardStreamRootFrameSchema,
	SwitchboardStreamSectionFrameSchema,
	SwitchboardStreamEscalateFrameSchema,
	SwitchboardStreamDoneFrameSchema,
]);

export type SwitchboardStreamRootFrame = z.infer<typeof SwitchboardStreamRootFrameSchema>;
export type SwitchboardStreamSectionFrame = z.infer<typeof SwitchboardStreamSectionFrameSchema>;
export type SwitchboardStreamEscalateFrame = z.infer<typeof SwitchboardStreamEscalateFrameSchema>;
export type SwitchboardStreamDoneFrame = z.infer<typeof SwitchboardStreamDoneFrameSchema>;
export type SwitchboardStreamFrame = z.infer<typeof SwitchboardStreamFrameSchema>;

function isReadOnlySection(section: SwitchboardSection): section is SwitchboardReadOnlySection {
	return section.kind !== 'clarifyChoices' && section.kind !== 'editableProposal';
}

function invalidFrameError(message: string): FrameApplyResult<SwitchboardProgressiveView> {
	return {
		ok: false,
		error: {
			code: 'invalid-frame',
			message,
			retryable: true,
		},
	};
}

/**
 * Canonical Switchboard NDJSON stream assembler:
 * - Enforces strict frame order (`root` -> `section`* -> `escalate`? -> `done`).
 * - Emits read-only progressive previews ONLY (`show` sections, and `detail-drawer` header
 *   on frame 1 followed by read-only sections with `escalateProposal: null`).
 * - Never exposes actionable `propose`, `clarify`, or `escalateProposal` until `done` + final
 *   validation complete (P1-1, P1-3, P2-1).
 */
export function createSwitchboardViewStreamAssembler(): NdjsonStreamAssembler<
	SwitchboardComposedView,
	SwitchboardStreamFrame,
	SwitchboardProgressiveView
> {
	let root: SwitchboardStreamRootFrame | null = null;
	const readOnlySections: SwitchboardReadOnlySection[] = [];
	let clarify: ClarifyChoicesSection | null = null;
	let proposal: EditableProposalSection | null = null;
	let escalateProposal: EditableProposalSection | null = null;
	let done = false;

	const buildProgressiveReadOnlyView = (): SwitchboardProgressiveView | null => {
		if (root === null) {
			return null;
		}
		if (root.mode === 'show') {
			if (readOnlySections.length === 0) return null;
			return {
				mode: 'show',
				title: root.title,
				subtitle: root.subtitle,
				sections: [...readOnlySections],
			};
		}
		if (root.mode === 'detail-drawer' && root.size !== null) {
			return {
				mode: 'detail-drawer',
				title: root.title,
				subtitle: root.subtitle,
				size: root.size,
				sections: [...readOnlySections],
				escalateProposal: null,
			};
		}
		return null;
	};

	const buildFinalCandidate = (): SwitchboardComposedView | null => {
		if (root === null) {
			return null;
		}
		switch (root.mode) {
			case 'show':
				if (readOnlySections.length === 0) return null;
				return {
					mode: 'show',
					title: root.title,
					subtitle: root.subtitle,
					sections: [...readOnlySections],
				};
			case 'clarify':
				if (clarify === null) return null;
				return {
					mode: 'clarify',
					title: root.title,
					subtitle: root.subtitle,
					clarify,
				};
			case 'propose':
				if (proposal === null) return null;
				return {
					mode: 'propose',
					title: root.title,
					subtitle: root.subtitle,
					proposal,
				};
			case 'detail-drawer':
				if (root.size === null || readOnlySections.length === 0) return null;
				return {
					mode: 'detail-drawer',
					title: root.title,
					subtitle: root.subtitle,
					size: root.size,
					sections: [...readOnlySections],
					escalateProposal,
				};
			default: {
				const exhaustive: never = root.mode;
				return exhaustive;
			}
		}
	};

	return {
		applyFrame: (frame): FrameApplyResult<SwitchboardProgressiveView> => {
			if (done) {
				return invalidFrameError('Received a stream frame after the terminal done frame.');
			}
			switch (frame.type) {
				case 'root': {
					if (root !== null) {
						return invalidFrameError('Received duplicate root frame.');
					}
					if (frame.mode === 'detail-drawer' && frame.size === null) {
						return invalidFrameError('Detail-drawer root frame must declare a drawer size.');
					}
					if (frame.mode !== 'detail-drawer' && frame.size !== null) {
						return invalidFrameError('Non-drawer root frame must set size to null.');
					}
					root = frame;
					// Open detail-drawer shell immediately on frame 1 in read-only loading state (P2-1).
					return { ok: true, partialView: buildProgressiveReadOnlyView() };
				}
				case 'section': {
					if (root === null) {
						return invalidFrameError('Received section frame before root frame.');
					}
					if (escalateProposal !== null) {
						return invalidFrameError('Received section frame after escalate frame.');
					}
					switch (root.mode) {
						case 'show':
						case 'detail-drawer': {
							if (!isReadOnlySection(frame.section)) {
								return invalidFrameError(
									`Section "${frame.section.kind}" is not allowed in "${root.mode}" mode.`,
								);
							}
							if (readOnlySections.length >= 6) {
								return invalidFrameError('Exceeded maximum of 6 sections per composed view.');
							}
							readOnlySections.push(frame.section);
							return { ok: true, partialView: buildProgressiveReadOnlyView() };
						}
						case 'clarify': {
							if (frame.section.kind !== 'clarifyChoices') {
								return invalidFrameError(
									`Clarify mode only accepts "clarifyChoices" sections, got "${frame.section.kind}".`,
								);
							}
							if (clarify !== null) {
								return invalidFrameError(
									'Clarify mode accepts at most one clarifyChoices section.',
								);
							}
							clarify = frame.section;
							return { ok: true, partialView: null };
						}
						case 'propose': {
							if (frame.section.kind !== 'editableProposal') {
								return invalidFrameError(
									`Propose mode only accepts "editableProposal" sections, got "${frame.section.kind}".`,
								);
							}
							if (proposal !== null) {
								return invalidFrameError(
									'Propose mode accepts at most one editableProposal section.',
								);
							}
							proposal = frame.section;
							// Hold proposal actions until terminal done + final validation (P1-1).
							return { ok: true, partialView: null };
						}
						default: {
							const exhaustiveMode: never = root.mode;
							return invalidFrameError(`Unsupported mode: ${String(exhaustiveMode)}`);
						}
					}
				}
				case 'escalate': {
					if (root === null || root.mode !== 'detail-drawer') {
						return invalidFrameError('Escalate frame is only valid in detail-drawer mode.');
					}
					if (readOnlySections.length === 0) {
						return invalidFrameError('Escalate frame must follow at least one drawer section.');
					}
					if (escalateProposal !== null) {
						return invalidFrameError('Received duplicate escalate frame.');
					}
					escalateProposal = frame.proposal;
					// Hold escalation action until terminal done + final validation (P1-1).
					return { ok: true, partialView: null };
				}
				case 'done': {
					if (root === null) {
						return invalidFrameError('Received done frame before root frame.');
					}
					done = true;
					return { ok: true, partialView: null, complete: true };
				}
				default: {
					const exhaustiveFrame: never = frame;
					return invalidFrameError(`Unexpected stream frame: ${String(exhaustiveFrame)}`);
				}
			}
		},
		buildFinalCandidate: (): unknown => buildFinalCandidate(),
		isDone: (): boolean => done,
	};
}

export function serializeSwitchboardViewToFrames(
	view: SwitchboardComposedView,
): readonly SwitchboardStreamFrame[] {
	switch (view.mode) {
		case 'show':
			return [
				{ type: 'root', mode: 'show', title: view.title, subtitle: view.subtitle, size: null },
				...view.sections.map((section): SwitchboardStreamSectionFrame => ({
					type: 'section',
					section,
				})),
				{ type: 'done' },
			];
		case 'clarify':
			return [
				{ type: 'root', mode: 'clarify', title: view.title, subtitle: view.subtitle, size: null },
				{ type: 'section', section: view.clarify },
				{ type: 'done' },
			];
		case 'propose':
			return [
				{ type: 'root', mode: 'propose', title: view.title, subtitle: view.subtitle, size: null },
				{ type: 'section', section: view.proposal },
				{ type: 'done' },
			];
		case 'detail-drawer':
			return [
				{
					type: 'root',
					mode: 'detail-drawer',
					title: view.title,
					subtitle: view.subtitle,
					size: view.size,
				},
				...view.sections.map((section): SwitchboardStreamSectionFrame => ({
					type: 'section',
					section,
				})),
				...(view.escalateProposal === null
					? []
					: ([{ type: 'escalate', proposal: view.escalateProposal }] as const)),
				{ type: 'done' },
			];
		default: {
			const exhaustive: never = view;
			return exhaustive;
		}
	}
}
