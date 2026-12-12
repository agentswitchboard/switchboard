import type { DraftFieldValue } from '../agent-task';
import type { CardDeclaration } from './card-declaration';

/** One draft field's value and who set it: the task's own schema type (`DraftFieldValueSchema`). */
export type { DraftFieldValue };

/** Who set a draft field's current value; the filled-by-agent icon shows for `agent` (E7). */
export type DraftFieldFilledBy = DraftFieldValue['filledBy'];

/** A card draft's field values by field id. */
export type DraftFieldMap = Readonly<Record<string, DraftFieldValue>>;

/** One value the agent sent for one field, as a `fill` frame carries it. */
export interface AgentFieldFill {
	readonly fieldId: string;
	readonly value: string;
}

export type FillRejectionReason =
	| 'unknown-field'
	| 'secret-field'
	| 'invalid-value'
	| 'wrong-card-kind';

export interface FillRejection {
	readonly fieldId: string;
	readonly reason: FillRejectionReason;
}

/** What became of one fill (program-design `#contracts`). */
export type FillResult =
	| { readonly kind: 'applied'; readonly fieldIds: readonly string[] }
	| { readonly kind: 'rejected'; readonly fieldId: string; readonly reason: FillRejectionReason };

/** The draft a fill is applied to: its card kind and its current field values. */
export interface FillableDraft {
	readonly cardKind: string;
	readonly fields: DraftFieldMap;
}

export interface ApplyAgentFillResult {
	readonly nextFields: DraftFieldMap;
	readonly result: FillResult;
}

/**
 * Applies one agent fill when, and only when, the declaration is the draft's own, names the field,
 * the field is not secret and the value parses under the field's schema. Anything else leaves the
 * draft unchanged and says why (R10).
 */
export function applyAgentFill(
	declaration: CardDeclaration,
	draft: FillableDraft,
	fill: AgentFieldFill,
): ApplyAgentFillResult {
	const rejected = (reason: FillRejectionReason): ApplyAgentFillResult => ({
		nextFields: draft.fields,
		result: { kind: 'rejected', fieldId: fill.fieldId, reason },
	});
	if (declaration.cardKind !== draft.cardKind) return rejected('wrong-card-kind');
	const field = declaration.fields.find((candidate) => candidate.fieldId === fill.fieldId);
	if (field === undefined) return rejected('unknown-field');
	if (field.secret) return rejected('secret-field');
	const parsed = field.valueSchema.safeParse(fill.value);
	if (!parsed.success) return rejected('invalid-value');
	return {
		nextFields: { ...draft.fields, [field.fieldId]: { value: parsed.data, filledBy: 'agent' } },
		result: { kind: 'applied', fieldIds: [field.fieldId] },
	};
}

export interface ApplyAgentFillsResult {
	readonly nextFields: DraftFieldMap;
	/** Each field a fill changed, once, in the order first applied. */
	readonly appliedFieldIds: readonly string[];
	/** Each refused fill with its reason, in the order sent. */
	readonly rejections: readonly FillRejection[];
}

/**
 * Applies an answer's fills in order, each judged on its own: a refused fill leaves its field as
 * it was and never stops the others. A later fill of the same field replaces an earlier one.
 */
export function applyAgentFills(
	declaration: CardDeclaration,
	draft: FillableDraft,
	fills: readonly AgentFieldFill[],
): ApplyAgentFillsResult {
	let fields = draft.fields;
	const appliedFieldIds: string[] = [];
	const rejections: FillRejection[] = [];
	for (const fill of fills) {
		const applied = applyAgentFill(declaration, { cardKind: draft.cardKind, fields }, fill);
		fields = applied.nextFields;
		switch (applied.result.kind) {
			case 'applied':
				for (const fieldId of applied.result.fieldIds) {
					if (!appliedFieldIds.includes(fieldId)) appliedFieldIds.push(fieldId);
				}
				break;
			case 'rejected':
				rejections.push({ fieldId: applied.result.fieldId, reason: applied.result.reason });
				break;
			default:
				applied.result satisfies never;
		}
	}
	return { nextFields: fields, appliedFieldIds, rejections };
}

/**
 * The person's own edit of one field: the value is theirs from now on, so that field's
 * filled-by-agent icon goes away while every other field keeps its own (R11, D18).
 */
export function editDraftFieldByPerson(
	fields: DraftFieldMap,
	fieldId: string,
	value: string,
): DraftFieldMap {
	return { ...fields, [fieldId]: { value, filledBy: 'person' } };
}
