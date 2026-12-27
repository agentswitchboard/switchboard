import {
	multiChoiceSelectionBounds,
	readMultiChoiceAnswer,
	type QuestionField,
} from './approval-schema';
import { isQuestionNumberSpelling } from './question-number';

/** Central refuses a longer answer (`QUESTION_ANSWER_MAX_BYTES`), counted as encoded JSON. */
export const QUESTION_ANSWER_MAX_BYTES = 128 * 1024;

export type QuestionAnswerValue =
	| { kind: 'selectedOptions'; selectedOptionIds: number[] }
	| { kind: 'text'; value: string }
	| { kind: 'number'; value: string }
	| { kind: 'boolean'; value: boolean };

/** The answer in Central's encoding. */
export interface AnsweredQuestion {
	kind: 'answered';
	fields: { fieldId: number; value: QuestionAnswerValue }[];
}

export interface EncodedQuestionAnswer {
	readonly answer: AnsweredQuestion;
	/** False while a required field has no answer or a field holds one Central would not read. */
	readonly complete: boolean;
}

/** One field's answer value, `undefined` when unanswered, or `null` when it cannot be sent. */
function encodeFieldValue(
	field: QuestionField,
	raw: string | undefined,
): QuestionAnswerValue | undefined | null {
	if (raw === undefined) return undefined;
	switch (field.kind) {
		case 'text':
			return raw.trim().length === 0 ? undefined : { kind: 'text', value: raw };
		case 'number': {
			const spelling = raw.trim();
			if (spelling.length === 0) return undefined;
			return isQuestionNumberSpelling(spelling) ? { kind: 'number', value: spelling } : null;
		}
		case 'boolean':
			if (raw === 'true') return { kind: 'boolean', value: true };
			return raw === 'false' ? { kind: 'boolean', value: false } : null;
		case 'singleChoice': {
			const optionId = Number(raw);
			return field.options.some((option) => option.optionId === optionId)
				? { kind: 'selectedOptions', selectedOptionIds: [optionId] }
				: null;
		}
		case 'multiChoice': {
			const selected = readMultiChoiceAnswer(raw);
			if (selected.length === 0) return undefined;
			const offered = new Set(field.options.map((option) => option.optionId));
			const bounds = multiChoiceSelectionBounds(field);
			return new Set(selected).size === selected.length &&
				selected.every((optionId) => offered.has(optionId)) &&
				selected.length >= bounds.min &&
				selected.length <= bounds.max
				? { kind: 'selectedOptions', selectedOptionIds: [...selected] }
				: null;
		}
		default:
			return field satisfies never;
	}
}

/** Encodes the form's values for Central. The form measures the same answer the page sends. */
export function encodeQuestionAnswer(
	fields: readonly QuestionField[],
	values: Readonly<Record<string, string>>,
): EncodedQuestionAnswer {
	const answered: AnsweredQuestion['fields'] = [];
	let complete = true;
	for (const field of fields) {
		const value = encodeFieldValue(field, values[String(field.fieldId)]);
		if (value === null || (value === undefined && field.required)) complete = false;
		if (value !== null && value !== undefined) answered.push({ fieldId: field.fieldId, value });
	}
	return { answer: { kind: 'answered', fields: answered }, complete };
}

/** How many encoded bytes the answer is over Central's limit; 0 when it can be sent. */
export function questionAnswerExcessBytes(answer: AnsweredQuestion): number {
	const bytes = new TextEncoder().encode(JSON.stringify(answer)).byteLength;
	return Math.max(0, bytes - QUESTION_ANSWER_MAX_BYTES);
}
