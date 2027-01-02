import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

/**
 * `person-link-wire-parity.ts` checks Central's strict approval records against
 * `central-person-link.gen.ts` at compile time. Central's own reply vectors
 * (`approval-person-reply-vectors.json`) exercise the decoders.
 *
 * D120 retired the `unprovenCall` request kind with its answer, view and parked-call state: central
 * refuses the old form. A request kind this page does not know yet still decodes, for display only.
 */

const uuidV7 = z.uuidv7();
/** Central's `CentralTime`: RFC 3339 with whole or fractional seconds. */
const centralTime = z.iso.datetime({ offset: true });
/** `OfferedOptionId`: an ordinal from 1 to 255. */
const offeredOptionId = z.number().int().min(1).max(255);
/** `QuestionFieldId`: an ordinal from 1 to 255. */
const questionFieldId = z.number().int().min(1).max(255);
/**
 * `QuestionNumber`: an optional `-`, an integer part without leading zeros, an optional fraction,
 * at most 40 characters, and never `-0`. No exponent, sign `+`, bare point or `NaN`.
 */
const questionNumberSchema = z
	.string()
	.max(40)
	.regex(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u)
	.refine((spelling) => spelling !== '-0', { message: 'QuestionNumber is never -0' });

export const approvalLeaseTargetKindSchema = z.enum(['topSession', 'workspaceRoot']);
export const decidedBySchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('person'), personId: z.string().min(1) }),
	z.strictObject({ kind: z.literal('session'), session: uuidV7 }),
	z.strictObject({
		kind: z.literal('approvalLease'),
		approvalGrantLeaseId: uuidV7,
		issuerPersonId: z.string().min(1),
		targetKind: approvalLeaseTargetKindSchema,
	}),
]);
export type DecidedBy = z.infer<typeof decidedBySchema>;

const deliverySchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('owed') }),
	z.strictObject({ kind: z.literal('receivedByHolder') }),
	z.strictObject({ kind: z.literal('closedWithoutReceipt') }),
]);

const approvalWindowSchema = z.strictObject({ raisedAt: centralTime, deadline: centralTime });

const optionLifetimeSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('thisRequest') }),
	z.strictObject({ kind: z.literal('thisTurn'), kept: z.enum(['nowhere', 'agentMemory']) }),
	z.strictObject({ kind: z.literal('thisSession'), kept: z.enum(['nowhere', 'agentMemory']) }),
	z.strictObject({
		kind: z.literal('keptUntilChanged'),
		kept: z.enum(['agentSettingsFile', 'agentRulesFile']),
	}),
	z.strictObject({ kind: z.literal('notVerified') }),
]);

const offeredOptionSchema = z.strictObject({
	id: offeredOptionId,
	label: z.string(),
	effect: z.enum(['allow', 'decline', 'abort']),
	lasts: optionLifetimeSchema,
});

/** A request from a Mac before 0.1.259, whose three texts that Mac may have cut. */
export const wireApprovalOfferSchema = z.strictObject({
	title: z.string(),
	description: z.string().nullable(),
	subject: z.string().nullable(),
	options: z.array(offeredOptionSchema).min(1).max(16),
});
export type WireApprovalOffer = z.infer<typeof wireApprovalOfferSchema>;

/**
 * A `u64` an agent reported. `z.int()` refuses values past 2^53, and one such size would then make
 * the whole list unreadable, so any whole number JSON can carry is read.
 */
const reportedByteCount = z
	.number()
	.nonnegative()
	.refine((size) => Number.isInteger(size), { message: 'Expected a whole number' });

/** `ToolRequestOffer`: the agent's request, whole and as it sent it. No text here has a limit. */
export const wireToolRequestOfferSchema = z.strictObject({
	title: z.string(),
	tool: z.string().nullable(),
	/** For the icon and heading only. */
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
		/** JSON text, not a value: `JSON.parse` would change its numbers and the order of its names. */
		z.strictObject({ kind: z.literal('reported'), json: z.string() }),
		z.strictObject({ kind: z.literal('notReported') }),
	]),
	changes: z.array(
		z.strictObject({ path: z.string(), oldText: z.string().nullable(), newText: z.string() }),
	),
	texts: z.array(z.string()),
	locations: z.array(
		z.strictObject({ path: z.string(), line: z.number().int().nonnegative().nullable() }),
	),
	attachments: z.array(
		z.strictObject({
			kind: z.enum(['image', 'audio', 'resource', 'terminal']),
			name: z.string().nullable(),
			size: reportedByteCount.nullable(),
		}),
	),
	options: z.array(offeredOptionSchema).min(1).max(255),
});
export type WireToolRequestOffer = z.infer<typeof wireToolRequestOfferSchema>;

const choiceOptionSchema = z.strictObject({ optionId: offeredOptionId, label: z.string() });
const choiceOptionsSchema = z.array(choiceOptionSchema).min(1).max(255);
const questionFieldBase = {
	fieldId: questionFieldId,
	label: z.string(),
	description: z.string().nullable(),
	required: z.boolean(),
};

export const wireQuestionFieldSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('text'), ...questionFieldBase }),
	z.strictObject({ kind: z.literal('number'), ...questionFieldBase }),
	z.strictObject({ kind: z.literal('boolean'), ...questionFieldBase }),
	z.strictObject({
		kind: z.literal('singleChoice'),
		...questionFieldBase,
		options: choiceOptionsSchema,
	}),
	z.strictObject({
		kind: z.literal('multiChoice'),
		...questionFieldBase,
		selection: z.strictObject({
			options: choiceOptionsSchema,
			min: z.number().int().min(0).max(255).nullable(),
			max: z.number().int().min(0).max(255).nullable(),
		}),
	}),
]);
export type WireQuestionField = z.infer<typeof wireQuestionFieldSchema>;

export const wireQuestionOfferSchema = z.strictObject({
	prompt: z.string(),
	fields: z.array(wireQuestionFieldSchema).min(1).max(255),
});
export type WireQuestionOffer = z.infer<typeof wireQuestionOfferSchema>;

export const wireQuestionAnswerValueSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('selectedOptions'),
		selectedOptionIds: z.array(offeredOptionId),
	}),
	z.strictObject({ kind: z.literal('text'), value: z.string() }),
	/** `QuestionNumber`: the exact decimal spelling, carried as a string. */
	z.strictObject({ kind: z.literal('number'), value: questionNumberSchema }),
	z.strictObject({ kind: z.literal('boolean'), value: z.boolean() }),
]);
export type WireQuestionAnswerValue = z.infer<typeof wireQuestionAnswerValueSchema>;

export const wireQuestionAnswerSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('answered'),
		fields: z.array(
			z.strictObject({ fieldId: questionFieldId, value: wireQuestionAnswerValueSchema }),
		),
	}),
	z.strictObject({ kind: z.literal('declined') }),
]);
export type WireQuestionAnswer = z.infer<typeof wireQuestionAnswerSchema>;

/** Central's `Answer`: the one decision a person sends, by request kind. */
export const wireApprovalAnswerSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('approval'), optionId: offeredOptionId }),
	z.strictObject({ kind: z.literal('question'), answer: wireQuestionAnswerSchema }),
]);
export type WireApprovalAnswer = z.infer<typeof wireApprovalAnswerSchema>;

const providerCancellationSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('stopped'),
		cause: z.enum([
			'turnStopped',
			'askReplaced',
			'askWithdrawn',
			'sessionClosed',
			'providerConnectionLost',
			'holderRefusedLocally',
		]),
	}),
	z.strictObject({ kind: z.literal('requesterGone') }),
	z.strictObject({ kind: z.literal('sessionEnded') }),
	z.strictObject({ kind: z.literal('enrollmentEnded') }),
]);

const providerWaitingSchema = z.strictObject({
	kind: z.literal('waiting'),
	status: z.enum(['pending', 'passedOn']),
});

/** Another destination's standing: who decided, or why the request ended without a decision. */
const providerStandingEndingSchema = z.strictObject({
	kind: z.literal('standing'),
	ending: z.discriminatedUnion('kind', [
		z.strictObject({ kind: z.literal('decided'), by: decidedBySchema }),
		z.strictObject({ kind: z.literal('cancelled'), reason: providerCancellationSchema }),
		z.strictObject({ kind: z.literal('timedOut') }),
	]),
});

/** `RequestStateView<OfferedOptionId, ProviderCancellation>`. Only the giver sees their answer. */
const providerApprovalStateSchema = z.discriminatedUnion('kind', [
	providerWaitingSchema,
	z.strictObject({
		kind: z.literal('ended'),
		ending: z.discriminatedUnion('kind', [
			providerStandingEndingSchema,
			z.strictObject({
				kind: z.literal('giver'),
				decision: z.strictObject({ by: decidedBySchema, answer: offeredOptionId }),
			}),
		]),
		endedAt: centralTime,
		delivery: deliverySchema,
	}),
]);

/** `RequestStateView<QuestionAnswer, ProviderCancellation>`. Only the giver sees their answer. */
const providerQuestionStateSchema = z.discriminatedUnion('kind', [
	providerWaitingSchema,
	z.strictObject({
		kind: z.literal('ended'),
		ending: z.discriminatedUnion('kind', [
			providerStandingEndingSchema,
			z.strictObject({
				kind: z.literal('giver'),
				decision: z.strictObject({ by: decidedBySchema, answer: wireQuestionAnswerSchema }),
			}),
		]),
		endedAt: centralTime,
		delivery: deliverySchema,
	}),
]);

/** Central's `RequestView`: the offer and state of one request, as this person may read it. */
const knownApprovalRequestViewSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('providerApproval'),
		requestId: uuidV7,
		sessionId: uuidV7,
		offer: wireApprovalOfferSchema,
		state: providerApprovalStateSchema,
		window: approvalWindowSchema,
	}),
	z.strictObject({
		kind: z.literal('providerToolRequest'),
		requestId: uuidV7,
		sessionId: uuidV7,
		offer: wireToolRequestOfferSchema,
		state: providerApprovalStateSchema,
		window: approvalWindowSchema,
	}),
	z.strictObject({
		kind: z.literal('providerQuestion'),
		requestId: uuidV7,
		sessionId: uuidV7,
		offer: wireQuestionOfferSchema,
		state: providerQuestionStateSchema,
		window: approvalWindowSchema,
	}),
]);

// A malformed known request, or one of the retired kind, must never be read as a future one.
const knownApprovalRequestKinds = new Set<string>([
	...knownApprovalRequestViewSchema.options.map((option) => option.shape.kind.value),
	'unprovenCall',
]);
/**
 * A request of a kind this page does not know. Only its own ID and kind must be readable: whatever
 * else a future kind leaves out or spells differently reads as not known, so it still gets a card
 * and never makes the rest of the list unreadable. It is never decided here.
 */
const unknownApprovalRequestViewSchema = z
	.looseObject({
		kind: z.string().min(1),
		requestId: uuidV7,
		sessionId: uuidV7.nullable().catch(null),
		state: z
			.object({ kind: z.string(), endedAt: centralTime.nullable().catch(null) })
			.nullable()
			.catch(null),
		window: z.object({ raisedAt: centralTime, deadline: centralTime }).nullable().catch(null),
	})
	.refine((view) => !knownApprovalRequestKinds.has(view.kind))
	.transform((view) => ({
		kind: 'unknown' as const,
		rawKind: view.kind,
		requestId: view.requestId,
		sessionId: view.sessionId,
		state:
			view.state?.kind === 'ended'
				? ({ kind: 'ended', endedAt: view.state.endedAt } as const)
				: ({ kind: 'waiting' } as const),
		window: view.window,
	}));

export const wireApprovalRequestViewSchema = z.union([
	knownApprovalRequestViewSchema,
	unknownApprovalRequestViewSchema,
]);
export type WireApprovalRequestView = z.infer<typeof wireApprovalRequestViewSchema>;

export const approvalListReplySchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('page'),
		items: z.array(wireApprovalRequestViewSchema),
		next: uuidV7.nullable(),
	}),
]);

export const approvalReadReplySchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('request'), view: wireApprovalRequestViewSchema }),
	/** Missing and hidden requests share this reply. */
	z.strictObject({ kind: z.literal('notVisible') }),
]);

const invalidAnswerSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('wrongKind') }),
	z.strictObject({ kind: z.literal('unofferedOption'), optionId: offeredOptionId }),
	z.strictObject({ kind: z.literal('unofferedField'), fieldId: questionFieldId }),
	z.strictObject({ kind: z.literal('missingRequiredField'), fieldId: questionFieldId }),
	z.strictObject({ kind: z.literal('repeatedField'), fieldId: questionFieldId }),
	z.strictObject({ kind: z.literal('wrongValueType'), fieldId: questionFieldId }),
	z.strictObject({
		kind: z.literal('repeatedSelection'),
		fieldId: questionFieldId,
		optionId: offeredOptionId,
	}),
	z.strictObject({ kind: z.literal('wrongSelectionCount'), fieldId: questionFieldId }),
]);

/** `InvalidApprovalEnding` is adjacently tagged: a variant's content sits under `reason`. */
const invalidApprovalEndingSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('digest'), reason: z.enum(['serialization', 'nonInteger']) }),
	z.strictObject({ kind: z.literal('requesterIsReader') }),
	z.strictObject({ kind: z.literal('bindingMismatch') }),
	z.strictObject({ kind: z.literal('answer'), reason: invalidAnswerSchema }),
	z.strictObject({ kind: z.literal('ineligibleDecider') }),
	z.strictObject({ kind: z.literal('destinationNotAdmitted') }),
	z.strictObject({ kind: z.literal('retainedDecisionMismatch') }),
	z.strictObject({ kind: z.literal('chronology') }),
]);

export const approvalInvalidReasonSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('invalidAnswer'), reason: invalidAnswerSchema }),
	z.strictObject({ kind: z.literal('invalidApprovalEnding'), reason: invalidApprovalEndingSchema }),
]);
export type ApprovalInvalidReason = z.infer<typeof approvalInvalidReasonSchema>;

export const approvalDecideReplySchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('savedDecision'),
		decision: z.strictObject({ by: decidedBySchema, answer: wireApprovalAnswerSchema }),
	}),
	/** An earlier decision won; its time is central's. */
	z.strictObject({ kind: z.literal('alreadyDecided'), by: decidedBySchema, at: centralTime }),
	z.strictObject({ kind: z.literal('tooLate') }),
	z.strictObject({ kind: z.literal('invalid'), reason: approvalInvalidReasonSchema }),
	z.strictObject({ kind: z.literal('notVisible') }),
	/** This operation ID already named a different decision. */
	z.strictObject({ kind: z.literal('operationConflict') }),
]);
export type ApprovalDecideReply = z.infer<typeof approvalDecideReplySchema>;

/** The person approval calls' bodies and answers, keyed by central's call names. */
export const personApprovalCalls = {
	listPersonApprovals: {
		body: z.strictObject({
			filter: z.enum(['waiting', 'all']),
			cursor: uuidV7.nullable().optional(),
			/** Only this agent session's requests; absent lists every session's. */
			sessionId: uuidV7.nullable().optional(),
			limit: z.number().int().min(1).max(100).optional(),
		}),
		answer: approvalListReplySchema,
	},
	readPersonApproval: {
		body: z.strictObject({ requestId: uuidV7 }),
		answer: approvalReadReplySchema,
	},
	decidePersonApproval: {
		body: z.strictObject({
			requestId: uuidV7,
			operationId: uuidV7,
			answer: wireApprovalAnswerSchema,
		}),
		answer: approvalDecideReplySchema,
	},
} as const;
