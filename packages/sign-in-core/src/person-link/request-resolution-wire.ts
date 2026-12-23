import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

/** Central's `JoinNote` bound, counted in Unicode scalar values (Rust `chars()`), not UTF-16 units. */
const joinNoteMaxScalars = 500;

/** A control character central refuses in a note: any `Cc` but line feed and tab. */
function isRefusedNoteControl(character: string): boolean {
	return /\p{Cc}/u.test(character) && character !== '\n' && character !== '\t';
}

/**
 * `JoinNote` as central's producer checks it (DA-E3, DA-E4): 1 to 500 Unicode scalar values, with
 * no control character but line feed and tab. A lone surrogate is no scalar value (a Rust `String`
 * cannot hold one), so an ill-formed string is refused first.
 */
export const joinNoteSchema = z
	.string()
	.refine((value) => value.isWellFormed(), { message: 'Expected well-formed UTF-16' })
	.refine(
		(value) => {
			const scalars = Array.from(value).length;
			return scalars >= 1 && scalars <= joinNoteMaxScalars;
		},
		{ message: 'Expected 1 to 500 Unicode scalar values' },
	)
	.refine((value) => !Array.from(value).some(isRefusedNoteControl), {
		message: 'Expected no control character but line feed and tab',
	});

export const joinRequestStateSchema = z.enum([
	'pending',
	'approved',
	'declined',
	'withdrawn',
	'expired',
	'superseded',
]);
export type JoinRequestState = z.infer<typeof joinRequestStateSchema>;
export const joinRequestDecisionSchema = z.enum(['approve', 'decline']);

/** `JoinRequestResolution`: why a join request ended, closed as central's Specta export names it. */
export const joinRequestResolutionSchema = z.enum([
	'managerApproved',
	'managerDeclined',
	'requesterStandingChanged',
	'requesterWithdrew',
	'expired',
	'directEnrollment',
	'workspaceArchived',
]);
export type JoinRequestResolution = z.infer<typeof joinRequestResolutionSchema>;

/** The resolutions central's producer allows for each state (`checkResolution`). */
const resolutionsByState: {
	readonly [State in JoinRequestState]: readonly (JoinRequestResolution | null)[];
} = {
	pending: [null],
	approved: ['managerApproved'],
	declined: ['managerDeclined', 'requesterStandingChanged'],
	withdrawn: ['requesterWithdrew'],
	expired: ['expired'],
	superseded: ['directEnrollment', 'workspaceArchived'],
};

/** Why a record's resolution cannot go with its state, or null when it can. */
export function resolutionMismatch(record: {
	readonly state: JoinRequestState;
	readonly resolutionReason: JoinRequestResolution | null;
}): string | null {
	return resolutionsByState[record.state].includes(record.resolutionReason)
		? null
		: `A ${record.state} join request cannot have resolution ${String(record.resolutionReason)}`;
}

/**
 * Why a manager's record names its decider or decision time wrongly for its state, or null when
 * it is right (`checkDecision`): only a manager's approval or decline names who decided, and every
 * request that ended has a time it ended.
 */
export function decisionMismatch(record: {
	readonly state: JoinRequestState;
	readonly decidedByPersonId: string | null;
	readonly decidedAt: string | null;
}): string | null {
	const decidedByManager = record.state === 'approved' || record.state === 'declined';
	if ((record.decidedByPersonId !== null) !== decidedByManager)
		return `A ${record.state} join request ${decidedByManager ? 'must' : 'cannot'} name its decider`;
	const ended = record.state !== 'pending';
	if ((record.decidedAt !== null) !== ended)
		return `A ${record.state} join request ${ended ? 'must' : 'cannot'} have a decision time`;
	return null;
}
