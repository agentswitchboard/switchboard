import { z } from 'zod';

z.config({ jitless: true });

function assertNever(value: never): never {
	throw new Error(`Unhandled approval variant: ${JSON.stringify(value)}`);
}

export const optionEffectSchema = z.enum(['allow', 'decline', 'abort']);
export type OptionEffect = z.infer<typeof optionEffectSchema>;

export const transientOptionStorageSchema = z.enum(['nowhere', 'agentMemory']);
export type TransientOptionStorage = z.infer<typeof transientOptionStorageSchema>;

export const retainedOptionStorageSchema = z.enum(['agentSettingsFile', 'agentRulesFile']);
export type RetainedOptionStorage = z.infer<typeof retainedOptionStorageSchema>;

export const optionLifetimeSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('thisRequest') }),
	z.object({
		kind: z.literal('forDuration'),
		durationMinutes: z.number().int().positive(),
		kept: transientOptionStorageSchema,
	}),
	z.object({ kind: z.literal('thisTurn'), kept: transientOptionStorageSchema }),
	z.object({ kind: z.literal('thisSession'), kept: transientOptionStorageSchema }),
	z.object({ kind: z.literal('keptUntilChanged'), kept: retainedOptionStorageSchema }),
	z.object({ kind: z.literal('notVerified') }),
]);
export type OptionLifetime = z.infer<typeof optionLifetimeSchema>;

export const offeredOptionSchema = z.object({
	id: z.number().int().positive(),
	label: z.string().min(1),
	effect: optionEffectSchema,
	lasts: optionLifetimeSchema,
});
export type OfferedOption = z.infer<typeof offeredOptionSchema>;

export const approvalOfferSchema = z.object({
	title: z.string().min(1),
	description: z.string().min(1).optional(),
	subject: z.string().min(1).optional(),
	options: z.array(offeredOptionSchema).min(1),
});
export type ApprovalOffer = z.infer<typeof approvalOfferSchema>;

/**
 * An agent's tool request, whole: no text may be changed, dropped or cut here, blank or not. The
 * `kind` is for an icon and a heading. `input.json` stays text, because parsing it would change it.
 */
export const toolRequestOfferSchema = z.object({
	title: z.string(),
	tool: z.string().nullable(),
	kind: z.enum([
		'read',
		'edit',
		'delete',
		'move',
		'search',
		'execute',
		'think',
		'fetch',
		'switchMode',
		'other',
	]),
	input: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('reported'), json: z.string() }),
		z.object({ kind: z.literal('notReported') }),
	]),
	/** `oldText: null` is a new file; an empty `newText` is an emptied one. */
	changes: z.array(
		z.object({ path: z.string(), oldText: z.string().nullable(), newText: z.string() }),
	),
	texts: z.array(z.string()),
	locations: z.array(z.object({ path: z.string(), line: z.number().nonnegative().nullable() })),
	attachments: z.array(
		z.object({
			kind: z.enum(['image', 'audio', 'resource', 'terminal']),
			name: z.string().nullable(),
			size: z.number().nonnegative().nullable(),
		}),
	),
	options: z.array(offeredOptionSchema).min(1),
});
export type ToolRequestOffer = z.infer<typeof toolRequestOfferSchema>;

export const questionChoiceOptionSchema = z.object({
	optionId: z.number().int().positive(),
	label: z.string().min(1),
});
export type QuestionChoiceOption = z.infer<typeof questionChoiceOptionSchema>;

export const questionFieldSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('text'),
		fieldId: z.number().int().positive(),
		label: z.string().min(1),
		description: z.string().min(1).optional(),
		required: z.boolean(),
	}),
	z.object({
		/** A decimal answer, sent as its exact spelling (Central's `QuestionNumber`). */
		kind: z.literal('number'),
		fieldId: z.number().int().positive(),
		label: z.string().min(1),
		description: z.string().min(1).optional(),
		required: z.boolean(),
	}),
	z.object({
		kind: z.literal('boolean'),
		fieldId: z.number().int().positive(),
		label: z.string().min(1),
		description: z.string().min(1).optional(),
		required: z.boolean(),
	}),
	z.object({
		kind: z.literal('singleChoice'),
		fieldId: z.number().int().positive(),
		label: z.string().min(1),
		description: z.string().min(1).optional(),
		required: z.boolean(),
		options: z.array(questionChoiceOptionSchema).min(1),
	}),
	z.object({
		/** Several options; `min` and `max` bound how many, defaulting to 0 and every option. */
		kind: z.literal('multiChoice'),
		fieldId: z.number().int().positive(),
		label: z.string().min(1),
		description: z.string().min(1).optional(),
		required: z.boolean(),
		options: z.array(questionChoiceOptionSchema).min(1),
		min: z.number().int().nonnegative().optional(),
		max: z.number().int().positive().optional(),
	}),
]);
export type QuestionField = z.infer<typeof questionFieldSchema>;

/** Separates selected option IDs in a `multiChoice` answer value, e.g. `"1,3"`. */
export const multiChoiceAnswerSeparator = ',';

/** The option IDs a `multiChoice` answer value names, in the order they were selected. */
export function readMultiChoiceAnswer(value: string | undefined): readonly number[] {
	if (value === undefined || value.length === 0) return [];
	return value
		.split(multiChoiceAnswerSeparator)
		.map((part) => Number(part))
		.filter((optionId) => Number.isInteger(optionId) && optionId > 0);
}

/** How many options a `multiChoice` field accepts, as Central counts them. */
export function multiChoiceSelectionBounds(
	field: Extract<QuestionField, { readonly kind: 'multiChoice' }>,
): { readonly min: number; readonly max: number } {
	return { min: field.min ?? 0, max: field.max ?? field.options.length };
}

export const questionOfferSchema = z.object({
	prompt: z.string().min(1),
	fields: z.array(questionFieldSchema).min(1),
});
export type QuestionOffer = z.infer<typeof questionOfferSchema>;

export const approvalRequestStatusSchema = z.enum([
	'waiting',
	'decided',
	'denied',
	'declined',
	'aborted',
	'expired',
	'timedOut',
	'cancelled',
]);
export type ApprovalRequestStatus = z.infer<typeof approvalRequestStatusSchema>;

export function isTerminalApprovalStatus(status: ApprovalRequestStatus): boolean {
	return status !== 'waiting';
}

/**
 * Canonical M2 approval provenance matching `program-design.html` (R12 / approvals/R45):
 * `originKind` is required (never implicit); `machine_session` requires a non-null `machineId`,
 * while `switchboard_bot` allows `machineId: null`.
 */
export const m2ApprovalProvenanceSchema = z.discriminatedUnion('originKind', [
	z.object({
		workspaceId: z.string().min(1),
		workspace: z.string().min(1),
		originKind: z.literal('machine_session'),
		machineId: z.string().min(1),
	}),
	z.object({
		workspaceId: z.string().min(1),
		workspace: z.string().min(1),
		originKind: z.literal('switchboard_bot'),
		machineId: z.string().min(1).nullable(),
	}),
]);
export type M2ApprovalProvenance = z.infer<typeof m2ApprovalProvenanceSchema>;

/**
 * A request whose source has not told us its workspace, origin or machine (Central's Release 1
 * `RequestView` carries none). Every provenance key is absent: none is invented, so a record either
 * carries complete provenance or none, never part of it.
 */
export const unattributedApprovalProvenanceSchema = z.object({
	workspaceId: z.undefined().optional(),
	workspace: z.undefined().optional(),
	originKind: z.undefined().optional(),
	machineId: z.undefined().optional(),
});
export type UnattributedApprovalProvenance = z.infer<typeof unattributedApprovalProvenanceSchema>;

export const approvalProvenanceSchema = z.union([
	m2ApprovalProvenanceSchema,
	unattributedApprovalProvenanceSchema,
]);
export type ApprovalProvenance = z.infer<typeof approvalProvenanceSchema>;

export const approvalLeaseDurationPresetSchema = z.enum(['1h', '8h', '24h']);
export const approvalLeaseStateSchema = z.enum([
	'pendingActivation',
	'active',
	'expired',
	'revoked',
	'targetEnded',
]);
export const approvalLeaseEndedReasonSchema = z.enum([
	'hardExpiry',
	'routerExpired',
	'revokedByPerson',
	'authorityStandingChanged',
	'targetSessionEnded',
	'routerRunRetired',
]);
export const approvalLeaseTargetSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('topSession'), workspaceId: z.uuidv7(), sessionId: z.uuidv7() }),
	z.strictObject({ kind: z.literal('workspaceRoot'), workspaceId: z.uuidv7() }),
]);
export type ApprovalLeaseTarget = z.infer<typeof approvalLeaseTargetSchema>;
export type ApprovalLeaseDurationPreset = z.infer<typeof approvalLeaseDurationPresetSchema>;
export type ApprovalLeaseState = z.infer<typeof approvalLeaseStateSchema>;
export type ApprovalLeaseEndedReason = z.infer<typeof approvalLeaseEndedReasonSchema>;

export const decidedByLeaseSchema = z.object({
	approvalGrantLeaseId: z.string().min(1),
	issuerPersonId: z.string().min(1),
	targetKind: z.enum(['topSession', 'workspaceRoot']),
});
export type DecidedByLease = z.infer<typeof decidedByLeaseSchema>;
export const approvalLeaseRecordSchema = z.object({
	approvalGrantLeaseId: z.uuidv7(),
	target: approvalLeaseTargetSchema,
	workspaceName: z.string(),
	durationPreset: approvalLeaseDurationPresetSchema,
	state: approvalLeaseStateSchema,
	endedReason: approvalLeaseEndedReasonSchema.nullable(),
	remaining: z.string(),
});
export type ApprovalLeaseRecord = z.infer<typeof approvalLeaseRecordSchema>;
const approvalRequestBaseSchema = z.object({
	decidedByLease: decidedByLeaseSchema.optional(),
	requestId: z.string().min(1),
	expiresLabel: z.string().min(1),
	sessionId: z.string().min(1).optional(),
	status: approvalRequestStatusSchema,
	decidedAt: z.iso.datetime({ offset: true }).optional(),
});

/** Typed M2 decision payload dispatched on one-tap clicks (R12 / V12, zero 2FA step-up). */
export const m2DecideAnswerSchema = z.union([
	z.strictObject({
		kind: z.literal('providerApproval'),
		optionId: z.number().int().positive(),
		effect: optionEffectSchema,
	}),
	z.strictObject({
		kind: z.literal('providerToolRequest'),
		optionId: z.number().int().positive(),
		effect: optionEffectSchema,
	}),
	z.strictObject({
		kind: z.literal('providerQuestion'),
		decision: z.literal('submit'),
		values: z.record(z.string().min(1), z.string()),
	}),
	z.strictObject({
		kind: z.literal('providerQuestion'),
		decision: z.enum(['decline', 'abort']),
	}),
]);
export type M2DecideAnswer = z.infer<typeof m2DecideAnswerSchema>;

export const m2DecideCallRequestSchema = z.strictObject({
	organizationId: z.string().min(1),
	requestId: z.string().min(1),
	operationId: z.string().min(1),
	answer: m2DecideAnswerSchema,
});
export type M2DecideCallRequest = z.infer<typeof m2DecideCallRequestSchema>;

const approvalRequestKindSchema = z.discriminatedUnion('kind', [
	approvalRequestBaseSchema.extend({
		kind: z.literal('providerApproval'),
		chosenOptionId: z.number().int().positive().optional(),
		offer: approvalOfferSchema,
	}),
	approvalRequestBaseSchema.extend({
		kind: z.literal('providerToolRequest'),
		chosenOptionId: z.number().int().positive().optional(),
		offer: toolRequestOfferSchema,
	}),
	/** A kind this page does not know. It carries no offer, so nothing can be allowed from it. */
	approvalRequestBaseSchema.extend({
		kind: z.literal('unknownApproval'),
		rawKind: z.string().min(1),
	}),
	approvalRequestBaseSchema.extend({
		kind: z.literal('providerQuestion'),
		/**
		 * Present when the question was decided by someone else and the answer is not shown to this
		 * reader: the card says it was decided, never that it was answered.
		 */
		answerWithheld: z.literal(true).optional(),
		offer: questionOfferSchema,
	}),
]);

export const approvalRequestRecordSchema = z.intersection(
	approvalRequestKindSchema,
	approvalProvenanceSchema,
);
export type ApprovalRequestRecord = z.infer<typeof approvalRequestRecordSchema>;

export interface FormattedOptionLifetime {
	readonly text: string;
	readonly unverified: boolean;
	readonly persistent: boolean;
}

export function formatOptionLifetime(lasts: OptionLifetime): FormattedOptionLifetime {
	switch (lasts.kind) {
		case 'thisRequest':
			return { text: 'This request only', unverified: false, persistent: false };
		case 'forDuration':
			return {
				text:
					lasts.kept === 'agentMemory'
						? `For ${String(lasts.durationMinutes)} min · Agent memory`
						: `For ${String(lasts.durationMinutes)} min`,
				unverified: false,
				persistent: false,
			};
		case 'thisTurn':
			return {
				text: lasts.kept === 'agentMemory' ? 'This turn · Agent memory' : 'This turn',
				unverified: false,
				persistent: false,
			};
		case 'thisSession':
			return {
				text: lasts.kept === 'agentMemory' ? 'This session · Agent memory' : 'This session',
				unverified: false,
				persistent: false,
			};
		case 'keptUntilChanged':
			return {
				text:
					lasts.kept === 'agentRulesFile'
						? 'Kept until changed · Rules file'
						: 'Kept until changed · Settings file',
				unverified: false,
				persistent: true,
			};
		case 'notVerified':
			return { text: 'Duration unverified by adapter', unverified: true, persistent: false };
		default:
			return assertNever(lasts);
	}
}
