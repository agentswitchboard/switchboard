import type { PersonApprovalDecisionOutcome } from '../person-approvals-calls';
const unreadAfterDecisionWords =
	'Its latest state could not be loaded right now. Refresh to try again.';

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
			if (outcome.by.kind === 'approvalLease')
				return 'This request was auto-approved by an active timed pass.';
			return 'This request was already decided.';
		case 'tooLate':
			return 'This request ended before your decision arrived.';
		case 'invalid': {
			const reason = outcome.reason.reason;
			switch (reason.kind) {
				case 'missingRequiredField':
					return 'Fill in all required fields and try again.';
				case 'wrongValueType':
				case 'wrongSelectionCount':
				case 'repeatedField':
				case 'repeatedSelection':
					return 'Check your answers and try again.';
				case 'wrongKind':
				case 'unofferedOption':
				case 'unofferedField':
					return 'That answer is not valid for this request. Refresh and try again.';
				case 'answer':
				case 'digest':
				case 'requesterIsReader':
				case 'bindingMismatch':
				case 'ineligibleDecider':
				case 'destinationNotAdmitted':
				case 'retainedDecisionMismatch':
				case 'chronology':
					return 'Switchboard could not accept this decision. Refresh to check the request.';
				default:
					return reason satisfies never;
			}
		}
		case 'notVisible':
			return 'This request is no longer visible to you.';
		case 'operationConflict':
			return 'That decision conflicts with an earlier one. Choose again.';
		case 'not-permitted':
			return notPermittedWords;
		case 'unavailable':
			return 'Switchboard did not answer. Your decision is safe to send again.';
		default:
			return outcome satisfies never;
	}
}
