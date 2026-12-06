import { z } from 'zod';

/**
 * Central's person approval wire (`approval-request-protocol` at codex-router `6766fecb1`), written
 * by hand like the other person-link calls and pinned by central's own reply vectors
 * (`approval-person-reply-vectors.json`). Every record is strict, as central's decoders deny
 * unknown fields, and every union is tagged by `kind`.
 */

const uuidV7 = z.uuidv7();
/** Central's `CentralTime`: RFC 3339 with whole or fractional seconds. */
const centralTime = z.iso.datetime({ offset: true });
/** `OfferedOptionId`: an ordinal from 1 to 16. */
const offeredOptionId = z.number().int().min(1).max(16);
/** `QuestionFieldId`: an ordinal from 1 to 32. */
const questionFieldId = z.number().int().min(1).max(32);
/**
 * `QuestionNumber`: an optional `-`, an integer part without leading zeros, an optional fraction,
 * at most 40 characters, and never `-0`. No exponent, sign `+`, bare point or `NaN`.
 */
const questionNumberSchema = z
	.string()
	.max(40)
	.regex(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u)
	.refine((spelling) => spelling !== '-0', { message: 'QuestionNumber is never -0' });

export const wireRequestKindSchema = z.enum([
	'providerApproval',
	'providerQuestion',
	'unprovenCall',
]);
export type WireRequestKind = z.infer<typeof wireRequestKindSchema>;

export const approvalRequestSummarySchema = z.strictObject({
	requestId: uuidV7,
	kind: wireRequestKindSchema,
	state: z.discriminatedUnion('kind', [
		z.strictObject({ kind: z.literal('waiting') }),
		z.strictObject({
			kind: z.literal('ended'),
			ending: z.enum(['decided', 'cancelled', 'timedOut']),
		}),
	]),
	raisedAt: centralTime,
	deadline: centralTime,
});
export type ApprovalRequestSummary = z.infer<typeof approvalRequestSummarySchema>;

export const approvalListReplySchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('page'),
		items: z.array(approvalRequestSummarySchema),
		/** Required and null at the end; otherwise the next page's cursor. */
		next: uuidV7.nullable(),
	}),
]);

export const decidedBySchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('person'), personId: z.string().min(1) }),
	z.strictObject({ kind: z.literal('session'), session: uuidV7 }),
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

export const wireApprovalOfferSchema = z.strictObject({
	title: z.string(),
	description: z.string().nullable(),
	subject: z.string().nullable(),
	options: z
		.array(
			z.strictObject({
				id: offeredOptionId,
				label: z.string(),
				effect: z.enum(['allow', 'decline', 'abort']),
				lasts: optionLifetimeSchema,
			}),
		)
		.min(1)
		.max(16),
});
export type WireApprovalOffer = z.infer<typeof wireApprovalOfferSchema>;

const choiceOptionSchema = z.strictObject({ optionId: offeredOptionId, label: z.string() });
const choiceOptionsSchema = z.array(choiceOptionSchema).min(1).max(16);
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
	fields: z.array(wireQuestionFieldSchema).min(1).max(32),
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

export const wireSessionCallDecisionSchema = z.enum(['allow', 'decline']);
export type WireSessionCallDecision = z.infer<typeof wireSessionCallDecisionSchema>;

/** Central's `Answer`: the one decision a person sends, by request kind. */
export const wireApprovalAnswerSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('approval'), optionId: offeredOptionId }),
	z.strictObject({ kind: z.literal('question'), answer: wireQuestionAnswerSchema }),
	z.strictObject({ kind: z.literal('unprovenCall'), decision: wireSessionCallDecisionSchema }),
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

const callCancellationSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('stopped'),
		cause: z.enum(['callWithdrawn', 'holderRefusedLocally']),
	}),
	z.strictObject({ kind: z.literal('requesterGone') }),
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

/** `ParkedCallStateView`: its waiting arm carries no status. */
const parkedCallStateSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('waiting') }),
	z.strictObject({
		kind: z.literal('ended'),
		ending: z.discriminatedUnion('kind', [
			z.strictObject({ kind: z.literal('decided'), personId: z.string().min(1) }),
			z.strictObject({
				kind: z.literal('giver'),
				decision: wireSessionCallDecisionSchema,
				personId: z.string().min(1),
			}),
			z.strictObject({ kind: z.literal('cancelled'), reason: callCancellationSchema }),
			z.strictObject({ kind: z.literal('timedOut') }),
		]),
		endedAt: centralTime,
		delivery: deliverySchema,
	}),
]);

export const wireSessionCallOperationSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('startSession'),
		agentProgram: z.enum(['claude', 'cursor']),
		workingFolder: z.string().min(1),
		/** `SessionCallMode`: the Router's own non-empty mode name. */
		mode: z.string().min(1),
		workFolders: z.array(z.string().min(1)).max(16),
	}),
	z.strictObject({ kind: z.literal('endSessionForGood'), sessionId: uuidV7 }),
]);
export type WireSessionCallOperation = z.infer<typeof wireSessionCallOperationSchema>;

/** Central's `RequestView`: the offer and state of one request, as this person may read it. */
export const wireApprovalRequestViewSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('providerApproval'),
		requestId: uuidV7,
		offer: wireApprovalOfferSchema,
		state: providerApprovalStateSchema,
		window: approvalWindowSchema,
	}),
	z.strictObject({
		kind: z.literal('providerQuestion'),
		requestId: uuidV7,
		offer: wireQuestionOfferSchema,
		state: providerQuestionStateSchema,
		window: approvalWindowSchema,
	}),
	z.strictObject({
		kind: z.literal('unprovenCall'),
		requestId: uuidV7,
		offer: z.strictObject({ operation: wireSessionCallOperationSchema }),
		state: parkedCallStateSchema,
		window: approvalWindowSchema,
	}),
]);
export type WireApprovalRequestView = z.infer<typeof wireApprovalRequestViewSchema>;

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

/** The three person approval calls' bodies and answers, keyed by central's call names. */
export const personApprovalCalls = {
	listPersonApprovals: {
		body: z.strictObject({ filter: z.enum(['waiting', 'all']), cursor: uuidV7.optional() }),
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
