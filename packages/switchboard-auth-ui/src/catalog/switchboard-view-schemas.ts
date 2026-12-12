import type { SwitchboardDestination } from '@agent-collaboration/switchboard-ui/shell';
import { z } from 'zod';

import {
	SwitchboardCardKindIdSchema,
	switchboardCardDeclarationRegistry,
} from './card-declarations/switchboard-card-declarations';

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

const locationItemSchema = z.strictObject({
	itemKind: z.string().max(40),
	itemId: z.string().max(200),
	title: z.string().max(120),
});
export const AgentLocationContextSchema = z.strictObject({
	page: ComposerDestinationSchema,
	selection: locationItemSchema.nullable(),
	listFilter: z
		.strictObject({ filterId: z.string().max(40), label: z.string().max(120) })
		.nullable(),
	visibleItems: z.array(locationItemSchema).max(50),
	availableCardKinds: z.array(SwitchboardCardKindIdSchema).max(20),
});
export type AgentLocationContext = z.infer<typeof AgentLocationContextSchema>;

export const TaskFieldValueSchema = z.strictObject({
	fieldId: z.string().min(1).max(60),
	value: z.string().max(2000),
});
const taskDraftSchema = z
	.strictObject({
		cardKind: SwitchboardCardKindIdSchema,
		fields: z.array(TaskFieldValueSchema).max(20),
	})
	.refine((draft) => {
		const declaration = switchboardCardDeclarationRegistry.get(draft.cardKind);
		// A person's unfinished edits need not be valid for commit. Only published fields may travel.
		return draft.fields.every(({ fieldId }) =>
			declaration?.fields.some((field) => !field.secret && field.fieldId === fieldId),
		);
	}, 'Only declared, non-secret draft fields can be sent.');

export const ComposerTaskRequestSchema = z.strictObject({
	submissionId: z.string().uuid(),
	prompt: z.string().trim().min(1).max(600),
	organizationName: z.string().max(120),
	viewerRole: ComposerViewerRoleSchema,
	location: AgentLocationContextSchema,
	task: z.strictObject({
		turns: z
			.array(z.strictObject({ ask: z.string().max(600), replyText: z.string().max(4000) }))
			.max(19),
		draft: taskDraftSchema.nullable(),
	}),
});
export type ComposerTaskRequest = z.infer<typeof ComposerTaskRequestSchema>;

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
 * Request Bar source contract until its mount is replaced. The edge accepts only task requests.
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
export const MAX_COMPOSER_KEY_VALUE_LENGTH = 240;
export const MAX_COMPOSER_PROMPT_LENGTH = 600;
/** Upper bound for a clarify choice's muted `targetSubtitle` line. */
export const MAX_CLARIFY_SUBTITLE_LENGTH = 120;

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
 * Every object uses `z.strictObject` and `.nullable()` (never `.optional()`).
 */
/** Entity kind a clarify choice acts on; selects the row's icon. */
export const ClarifyTargetKindSchema = z.enum([
	'passkey',
	'device',
	'workspace',
	'approval',
	'security',
	'general',
]);

/**
 * One clarify choice rendered as a structured entity row: the target it acts on, the action,
 * and whether that action removes or revokes something (`destructive`).
 */
export const ClarifyChoiceSchema = z.strictObject({
	targetKind: ClarifyTargetKindSchema,
	targetTitle: z.string().min(1).max(80),
	targetSubtitle: z.string().max(MAX_CLARIFY_SUBTITLE_LENGTH).nullable(),
	actionLabel: z.string().min(1).max(32),
	destructive: z.boolean(),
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
	value: z.string().max(MAX_COMPOSER_KEY_VALUE_LENGTH),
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

export type ClarifyTargetKind = z.infer<typeof ClarifyTargetKindSchema>;
export type ClarifyChoice = z.infer<typeof ClarifyChoiceSchema>;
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
 * Read-only progressive view state emitted while a stream is in flight.
 * Never carries actionable `propose`, `clarify`, or `escalateProposal` controls (P1-1 + P2-1).
 */
export type SwitchboardProgressiveView =
	| {
			readonly mode: 'show';
			readonly title: string;
			readonly subtitle: string | null;
			readonly sections: readonly SwitchboardReadOnlySection[];
	  }
	| {
			readonly mode: 'detail-drawer';
			readonly title: string;
			readonly subtitle: string | null;
			readonly size: DetailDrawerSize;
			readonly sections: readonly SwitchboardReadOnlySection[];
			readonly escalateProposal: null;
	  };
