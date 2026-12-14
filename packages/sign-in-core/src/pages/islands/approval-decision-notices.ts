import type { PersonApprovalDecisionOutcome } from './person-approvals-calls';
const unreadAfterDecisionWords =
	'Its latest state could not be read from central. Refresh to try again.';

export const notPermittedWords =
	'You do not have permission to decide approvals in this organization.';
/** What the person is told when central answered a decision but the request could not be read. */
export function unreadAfterDecisionNotice(outcome: PersonApprovalDecisionOutcome): string {
	return `${decisionOutcomeWords(outcome) ?? 'Your decision was saved.'} ${unreadAfterDecisionWords}`;
}

/** What the person is told about central's answer to their decision, if anything. */
export function decisionOutcomeWords(outcome: PersonApprovalDecisionOutcome): string | null {
	switch (outcome.kind) {
		case 'savedDecision':
			return null;
		case 'alreadyDecided':
			return 'This request was already decided.';
		case 'tooLate':
			return 'This request ended before your decision arrived.';
		case 'invalid':
			return `Central did not accept that answer (${outcome.reason.reason.kind}).`;
		case 'notVisible':
			return 'This request is no longer visible to you.';
		case 'operationConflict':
			return 'That decision conflicts with an earlier one. Choose again.';
		case 'not-permitted':
			return notPermittedWords;
		case 'unavailable':
			return 'Central did not answer. Your decision is safe to send again.';
		default:
			return outcome satisfies never;
	}
}
