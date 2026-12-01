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
]);
export type QuestionField = z.infer<typeof questionFieldSchema>;

export const questionOfferSchema = z.object({
	prompt: z.string().min(1),
	fields: z.array(questionFieldSchema).min(1),
});
export type QuestionOffer = z.infer<typeof questionOfferSchema>;

export const sessionCallOperationSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('startSession'),
		agentProgram: z.enum(['claude', 'cursor']),
		workingFolder: z.string().min(1),
		mode: z.enum(['default', 'fullAccess']),
		workFolders: z.array(z.string().min(1)),
	}),
	z.object({
		kind: z.literal('endSessionForGood'),
		sessionId: z.string().min(1),
	}),
]);
export type SessionCallOperation = z.infer<typeof sessionCallOperationSchema>;

export const callOfferSchema = z.object({
	operation: sessionCallOperationSchema,
});
export type CallOffer = z.infer<typeof callOfferSchema>;

export const approvalRequestStatusSchema = z.enum([
	'waiting',
	'decided',
	'declined',
	'aborted',
	'timedOut',
]);
export type ApprovalRequestStatus = z.infer<typeof approvalRequestStatusSchema>;

/**
 * Who raised the request (approvals/R45). A machine session always names its machine; a
 * Switchboard bot may act without one, so only that origin allows `machineId: null`. Records
 * that omit `originKind` are machine sessions.
 */
export const approvalRequestOriginSchema = z.union([
	z.object({
		originKind: z.literal('machine_session').optional(),
		machineId: z.string().min(1),
	}),
	z.object({
		originKind: z.literal('switchboard_bot'),
		machineId: z.string().min(1).nullable(),
	}),
]);
export type ApprovalRequestOrigin = z.infer<typeof approvalRequestOriginSchema>;

const approvalRequestBaseSchema = z.object({
	requestId: z.string().min(1),
	workspace: z.string().min(1),
	expiresLabel: z.string().min(1),
	status: approvalRequestStatusSchema,
});

/** Decisions a person can make on an unproven session call (R12 Case 1). */
export const unprovenCallDecisionSchema = z.enum(['allow', 'decline', 'abort']);
export type UnprovenCallDecision = z.infer<typeof unprovenCallDecisionSchema>;

const approvalRequestKindSchema = z.discriminatedUnion('kind', [
	approvalRequestBaseSchema.extend({
		kind: z.literal('providerApproval'),
		chosenOptionId: z.number().int().positive().optional(),
		offer: approvalOfferSchema,
	}),
	approvalRequestBaseSchema.extend({
		kind: z.literal('providerQuestion'),
		offer: questionOfferSchema,
	}),
	approvalRequestBaseSchema.extend({
		kind: z.literal('unprovenCall'),
		decision: unprovenCallDecisionSchema.optional(),
		offer: callOfferSchema,
	}),
]);

export const approvalRequestRecordSchema = z.intersection(
	approvalRequestKindSchema,
	approvalRequestOriginSchema,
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
