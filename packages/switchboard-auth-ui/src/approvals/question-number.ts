/** Central's `QuestionNumber` spelling: optional `-`, no leading zero, optional fraction, no `-0`. */
const questionNumberSpelling = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u;
const maxQuestionNumberLength = 40;

export function isQuestionNumberSpelling(value: string): boolean {
	return (
		value.length <= maxQuestionNumberLength && value !== '-0' && questionNumberSpelling.test(value)
	);
}
