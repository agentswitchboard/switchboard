import type {
	ComposerViewValidationResult,
	FrameApplyResult,
	NdjsonStreamAssembler,
} from '@agent-collaboration/switchboard-genui';
import type { SwitchboardDestination } from '@agent-collaboration/switchboard-ui/shell';
import { z } from 'zod';

z.config({ jitless: true });

export const DestinationSchema: z.ZodType<SwitchboardDestination> = z.enum([
	'approvals',
	'workspaces',
	'machines',
	'people',
	'security',
]);

export type { SwitchboardDestination };

/**
 * Live DEL-UI-3 destinations reachable through the Request Bar composer.
 * `machines` is added in DEL-UI-5 once D9 opens.
 */
export const ComposerDestinationSchema = z.enum(['approvals', 'workspaces', 'people', 'security']);

export type ComposerDestination = z.infer<typeof ComposerDestinationSchema>;

export const ComposerViewerRoleSchema = z.enum(['owner', 'member']);
export type ComposerViewerRole = z.infer<typeof ComposerViewerRoleSchema>;

export const KnownWorkspaceSummarySchema = z.strictObject({
	id: z.string().min(1).max(128),
	name: z.string().max(120),
});

export type KnownWorkspaceSummary = z.infer<typeof KnownWorkspaceSummarySchema>;

export const KnownPasskeySummarySchema = z.strictObject({
	id: z.string().min(1).max(256),
	label: z.string().max(120),
});

export type KnownPasskeySummary = z.infer<typeof KnownPasskeySummarySchema>;

/**
 * Non-secret UI context forwarded by `POST /api/ui/compose` to the stateless composer proxy.
 * Strictly rejects unknown keys so callers cannot accidentally smuggle credentials or cookies.
 */
export const ComposerProxyRequestSchema = z.strictObject({
	submissionId: z.string().uuid(),
	prompt: z.string().trim().min(1).max(600),
	destination: ComposerDestinationSchema,
	organizationName: z.string().max(120),
	viewerRole: ComposerViewerRoleSchema,
	activeProposalKind: z.enum(['createWorkspace', 'removePasskey']).nullable(),
	knownWorkspaces: z.array(KnownWorkspaceSummarySchema).max(50),
	knownPasskeys: z.array(KnownPasskeySummarySchema).max(50),
	pendingApprovalCount: z.number().int().min(0),
});

export type ComposerProxyRequest = z.infer<typeof ComposerProxyRequestSchema>;

export const MAX_COMPOSER_CONTEXT_ITEMS = 50;
export const MAX_COMPOSER_LABEL_LENGTH = 120;
export const MAX_COMPOSER_TABLE_ROWS = 50;
export const MAX_COMPOSER_TITLE_LENGTH = 160;
export const MAX_COMPOSER_SUBTITLE_LENGTH = 240;
export const MAX_COMPOSER_PROMPT_LENGTH = 600;

export function truncateComposerText(value: string, maxLength: number): string {
	return value.length <= maxLength ? value : value.slice(0, maxLength);
}

export function clampComposerContext(input: {
	readonly organizationName: string;
	readonly knownWorkspaces: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys: readonly KnownPasskeySummary[];
	readonly pendingApprovalCount: number;
}): {
	readonly organizationName: string;
	readonly knownWorkspaces: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys: readonly KnownPasskeySummary[];
	readonly pendingApprovalCount: number;
} {
	return {
		organizationName: truncateComposerText(input.organizationName, MAX_COMPOSER_LABEL_LENGTH),
		knownWorkspaces: input.knownWorkspaces.slice(0, MAX_COMPOSER_CONTEXT_ITEMS).map((ws) => ({
			id: truncateComposerText(ws.id, 128),
			name: truncateComposerText(ws.name, MAX_COMPOSER_LABEL_LENGTH),
		})),
		knownPasskeys: input.knownPasskeys.slice(0, MAX_COMPOSER_CONTEXT_ITEMS).map((pk) => ({
			id: truncateComposerText(pk.id, 256),
			label: truncateComposerText(pk.label, MAX_COMPOSER_LABEL_LENGTH),
		})),
		pendingApprovalCount: Math.max(0, Math.floor(input.pendingApprovalCount)),
	};
}

/**
 * Closed DEL-UI-3 editable proposal union (E4).
 * `revokeMachine` is added in DEL-UI-5 once D9 opens.
 */
export const ProposalPayloadSchema = z.discriminatedUnion('proposalKind', [
	z.strictObject({
		proposalKind: z.literal('createWorkspace'),
		name: z.string().max(120),
		description: z.string().max(500),
	}),
	z.strictObject({
		proposalKind: z.literal('removePasskey'),
		passkeyId: z.string().min(1).max(256),
	}),
]);

export type SwitchboardProposalPayload = z.infer<typeof ProposalPayloadSchema>;

/**
 * Canonical Zod v4 section schemas for constrained JSON decoding (D3).
 * Every object uses `z.strictObject` and `.nullable()` (never `.optional()`) so
 * `z.toJSONSchema(..., { target: 'draft-7' })` emits `additionalProperties: false` and
 * lists every property in `required` for OpenAI/OpenRouter/Anthropic `strict: true` decoding.
 */
export const ClarifyChoiceSchema = z.strictObject({
	label: z.string().min(1).max(80),
	refinedPrompt: z.string().min(1).max(600),
});

export const ClarifyChoicesSectionSchema = z.strictObject({
	kind: z.literal('clarifyChoices'),
	question: z.string().min(1).max(200),
	choices: z.array(ClarifyChoiceSchema).min(2).max(4),
});

export const DataTableSectionSchema = z.strictObject({
	kind: z.literal('dataTable'),
	title: z.string().min(1).max(160),
	columns: z.array(z.string().min(1).max(60)).min(1).max(6),
	rows: z.array(z.array(z.string().max(240)).max(6)).max(50),
	emptyMessage: z.string().min(1).max(200),
});

export const EditableProposalSectionSchema = z.strictObject({
	kind: z.literal('editableProposal'),
	payload: ProposalPayloadSchema,
	advisoryTitle: z.string().min(1).max(120),
	confirmLabel: z.string().min(1).max(60),
});

export const ApprovalSummaryListSectionSchema = z.strictObject({
	kind: z.literal('approvalSummaryList'),
	filter: z.enum(['all', 'machine-login']),
	workspaceId: z.string().min(1).max(128).nullable(),
});

export const StatusNoticeSectionSchema = z.strictObject({
	kind: z.literal('statusNotice'),
	tone: z.enum(['info', 'warning', 'destructive']),
	title: z.string().min(1).max(120),
	detail: z.string().min(1).max(400),
});

export const KeyValueItemSchema = z.strictObject({
	label: z.string().min(1).max(80),
	value: z.string().max(240),
	monospace: z.boolean(),
});

export const KeyValueListSectionSchema = z.strictObject({
	kind: z.literal('keyValueList'),
	title: z.string().min(1).max(160),
	items: z.array(KeyValueItemSchema).min(1).max(20),
});

export const TimelineEntrySchema = z.strictObject({
	timestamp: z.string().min(1).max(80),
	label: z.string().min(1).max(120),
	detail: z.string().max(300).nullable(),
	tone: z.enum(['neutral', 'info', 'warning', 'destructive']),
});

export const TimelineListSectionSchema = z.strictObject({
	kind: z.literal('timelineList'),
	title: z.string().min(1).max(160),
	entries: z.array(TimelineEntrySchema).min(1).max(25),
});

export const SwitchboardReadOnlySectionSchema = z.discriminatedUnion('kind', [
	DataTableSectionSchema,
	ApprovalSummaryListSectionSchema,
	StatusNoticeSectionSchema,
	KeyValueListSectionSchema,
	TimelineListSectionSchema,
]);

export const SwitchboardSectionSchema = z.discriminatedUnion('kind', [
	ClarifyChoicesSectionSchema,
	DataTableSectionSchema,
	EditableProposalSectionSchema,
	ApprovalSummaryListSectionSchema,
	StatusNoticeSectionSchema,
	KeyValueListSectionSchema,
	TimelineListSectionSchema,
]);

export type ClarifyChoicesSection = z.infer<typeof ClarifyChoicesSectionSchema>;
export type DataTableSection = z.infer<typeof DataTableSectionSchema>;
export type EditableProposalSection = z.infer<typeof EditableProposalSectionSchema>;
export type ApprovalSummaryListSection = z.infer<typeof ApprovalSummaryListSectionSchema>;
export type StatusNoticeSection = z.infer<typeof StatusNoticeSectionSchema>;
export type KeyValueListSection = z.infer<typeof KeyValueListSectionSchema>;
export type TimelineListSection = z.infer<typeof TimelineListSectionSchema>;
export type SwitchboardReadOnlySection = z.infer<typeof SwitchboardReadOnlySectionSchema>;
export type SwitchboardSection = z.infer<typeof SwitchboardSectionSchema>;

export const DetailDrawerSizeSchema = z.enum(['sm', 'md', 'lg']);
export type DetailDrawerSize = z.infer<typeof DetailDrawerSizeSchema>;

export const SwitchboardShowViewSchema = z.strictObject({
	mode: z.literal('show'),
	title: z.string().min(1).max(160),
	subtitle: z.string().max(240).nullable(),
	sections: z.array(SwitchboardReadOnlySectionSchema).min(1).max(6),
});

export const SwitchboardClarifyViewSchema = z.strictObject({
	mode: z.literal('clarify'),
	title: z.string().min(1).max(160),
	subtitle: z.string().max(240).nullable(),
	clarify: ClarifyChoicesSectionSchema,
});

export const SwitchboardProposeViewSchema = z.strictObject({
	mode: z.literal('propose'),
	title: z.string().min(1).max(160),
	subtitle: z.string().max(240).nullable(),
	proposal: EditableProposalSectionSchema,
});

export const SwitchboardDetailDrawerViewSchema = z.strictObject({
	mode: z.literal('detail-drawer'),
	title: z.string().min(1).max(160),
	subtitle: z.string().max(240).nullable(),
	size: DetailDrawerSizeSchema,
	sections: z.array(SwitchboardReadOnlySectionSchema).min(1).max(6),
	escalateProposal: EditableProposalSectionSchema.nullable(),
});

/**
 * Single canonical Zod v4 discriminated-union schema governing Switchboard composed views (D1 + D3).
 */
export const SwitchboardComposedViewSchema = z.discriminatedUnion('mode', [
	SwitchboardShowViewSchema,
	SwitchboardClarifyViewSchema,
	SwitchboardProposeViewSchema,
	SwitchboardDetailDrawerViewSchema,
]);

export type SwitchboardShowView = z.infer<typeof SwitchboardShowViewSchema>;
export type SwitchboardClarifyView = z.infer<typeof SwitchboardClarifyViewSchema>;
export type SwitchboardProposeView = z.infer<typeof SwitchboardProposeViewSchema>;
export type SwitchboardDetailDrawerView = z.infer<typeof SwitchboardDetailDrawerViewSchema>;
export type SwitchboardComposedView = z.infer<typeof SwitchboardComposedViewSchema>;

/**
 * Cached Draft-07 JSON Schema emitted directly from `SwitchboardComposedViewSchema` for
 * provider-enforced `strict: true` constrained decoding.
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

function invalidFrameError(message: string): FrameApplyResult<SwitchboardComposedView> {
	return {
		ok: false,
		error: {
			code: 'invalid-frame',
			message,
			retryable: true,
		},
	};
}

export function createSwitchboardViewStreamAssembler(): NdjsonStreamAssembler<
	SwitchboardComposedView,
	SwitchboardStreamFrame
> {
	let root: SwitchboardStreamRootFrame | null = null;
	const readOnlySections: SwitchboardReadOnlySection[] = [];
	let clarify: ClarifyChoicesSection | null = null;
	let proposal: EditableProposalSection | null = null;
	let escalateProposal: EditableProposalSection | null = null;
	let done = false;

	const buildCurrentCandidate = (): SwitchboardComposedView | null => {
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
		applyFrame: (frame): FrameApplyResult<SwitchboardComposedView> => {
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
					return { ok: true, partialView: null };
				}
				case 'section': {
					if (root === null) {
						return invalidFrameError('Received section frame before root frame.');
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
							return { ok: true, partialView: buildCurrentCandidate() };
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
							return { ok: true, partialView: buildCurrentCandidate() };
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
							return { ok: true, partialView: buildCurrentCandidate() };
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
					if (escalateProposal !== null) {
						return invalidFrameError('Received duplicate escalate frame.');
					}
					escalateProposal = frame.proposal;
					return { ok: true, partialView: buildCurrentCandidate() };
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
		buildFinalCandidate: (): unknown => buildCurrentCandidate(),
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
