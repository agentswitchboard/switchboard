import type { PersonLinkTokenClaims } from '#sign-in-core/contracts/person-link-token';
import type {
	FleetCallRecovery,
	RunOrganizationFleetCall,
} from '#sign-in-core/organizations/organization-fleet-call';
import { withinDeadline } from '#sign-in-core/organizations/within-deadline';
import {
	personLinkMintRefusal,
	type PersonLinkMintDecision,
	type PersonLinkMintRefusal,
	type PersonLinkSigning,
} from '#sign-in-core/person-link/person-link-mint-route';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/** What one send of an authorized mint produced. */
type PersonLinkMintSendAnswer =
	| { readonly kind: 'minted'; readonly token: string }
	/** The client's last link, with a token from this route, did not open: central's 503 stands in. */
	| { readonly kind: 'previous-link-not-opened' }
	| { readonly kind: 'signing-unavailable' }
	| { readonly kind: 'deadline-passed' };

/** The mint's end: a signed token for the client to dial central with, or sign-in's refusal. */
export type PersonLinkMintResult =
	| {
			readonly kind: 'minted';
			readonly organizationId: OrganizationId;
			readonly token: string;
			readonly recovery: FleetCallRecovery;
	  }
	| PersonLinkMintRefusal;

/**
 * An authorized mint is a sign-in to Fleet call (Lead, Option A): it goes through the
 * organization's guard run like every other one, in the order authenticate (the decision), guard,
 * sign. A refused decision never runs the guard; a guard that keeps the call back answers 503
 * `central-link-unavailable` with nothing signed.
 *
 * The client's own dial to central is the call's first send, which sign-in never sees (D7: the
 * first send is not bounded by the run), so a normal first mint signs unbounded. A client whose
 * link did not open says so on its next mint, which stands in for central's own 503: the run
 * probes central and, only when central answers that it holds nothing, recovers the organization
 * and mints once inside the run's deadline (WS7, R-retrysignal). That holds whichever 503 led to
 * the recovery, the call's or the guard's push: the recovery mint is signed inside the run, under
 * its live deadline, and a token signed after the deadline is dropped. Anything short of a
 * recovery mints nothing.
 */
export async function mintGuardedPersonLink(props: {
	readonly decision: PersonLinkMintDecision;
	readonly runFleetCall: RunOrganizationFleetCall;
	readonly signToken: (claims: PersonLinkTokenClaims) => Promise<PersonLinkSigning>;
}): Promise<PersonLinkMintResult> {
	const { decision } = props;
	if (decision.kind === 'refuse') return decision;
	const { claims } = decision;
	const afterUnopenedLink = decision.request.previousAttempt === 'not-opened';
	async function signUnbounded(): Promise<PersonLinkMintSendAnswer> {
		const signed = await props.signToken(claims);
		return signed.kind === 'signed'
			? { kind: 'minted', token: signed.token }
			: { kind: 'signing-unavailable' };
	}
	/** A recovery mint: answered at the deadline, and its token dropped if signed after it. */
	async function signWithinDeadline(signal: AbortSignal): Promise<PersonLinkMintSendAnswer> {
		return withinDeadline(
			signal,
			async (): Promise<PersonLinkMintSendAnswer> => {
				const signed = await signUnbounded();
				return signal.aborted ? { kind: 'deadline-passed' } : signed;
			},
			{ kind: 'deadline-passed' },
		);
	}
	const run = await props.runFleetCall<PersonLinkMintSendAnswer>({
		organizationId: decision.organizationId,
		send: async (attempt) => {
			switch (attempt.kind) {
				case 'first':
					return afterUnopenedLink ? { kind: 'previous-link-not-opened' } : signUnbounded();
				case 'first-after-push-recovery':
					// The push's recovery answered the stand-in for the unopened link: mint, in the run.
					return afterUnopenedLink ? signWithinDeadline(attempt.signal) : signUnbounded();
				case 'retry':
					return signWithinDeadline(attempt.signal);
				default:
					return attempt satisfies never;
			}
		},
		answeredUnavailable: (answer) => answer.kind === 'previous-link-not-opened',
		atDeadline: { kind: 'deadline-passed' },
	});
	if (run.kind === 'held') return personLinkMintRefusal(503, 'central-link-unavailable');
	switch (run.answer.kind) {
		case 'minted':
			return {
				kind: 'minted',
				organizationId: decision.organizationId,
				token: run.answer.token,
				recovery: run.recovery,
			};
		case 'signing-unavailable':
			return personLinkMintRefusal(503, 'signing-unavailable');
		case 'previous-link-not-opened':
		case 'deadline-passed':
			return personLinkMintRefusal(503, 'central-link-unavailable');
		default:
			return run.answer satisfies never;
	}
}
