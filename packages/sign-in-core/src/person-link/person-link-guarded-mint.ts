import type { PersonLinkTokenClaims } from '#sign-in-core/contracts/person-link-token';
import type {
	FleetCallRecovery,
	RunOrganizationFleetCall,
} from '#sign-in-core/organizations/organization-fleet-call';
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
 * first send is not bounded by the run). A client whose link did not open says so on its next
 * mint, which stands in for central's own 503: the run probes central and, only when central
 * answers that it holds nothing, recovers the organization and mints once inside the run's
 * deadline (WS7, R-retrysignal). Anything short of a recovery mints nothing.
 */
export async function mintGuardedPersonLink(props: {
	readonly decision: PersonLinkMintDecision;
	readonly runFleetCall: RunOrganizationFleetCall;
	readonly signToken: (claims: PersonLinkTokenClaims) => Promise<PersonLinkSigning>;
}): Promise<PersonLinkMintResult> {
	const { decision } = props;
	if (decision.kind === 'refuse') return decision;
	const afterUnopenedLink = decision.request.previousAttempt === 'not-opened';
	const run = await props.runFleetCall<PersonLinkMintSendAnswer>({
		organizationId: decision.organizationId,
		send: async (retry) => {
			if (retry === null && afterUnopenedLink) return { kind: 'previous-link-not-opened' };
			const signed = await props.signToken(decision.claims);
			if (signed.kind === 'unavailable') return { kind: 'signing-unavailable' };
			// The run already answered at its deadline while this was signed: the token is dropped.
			if (retry?.signal.aborted === true) return { kind: 'deadline-passed' };
			return { kind: 'minted', token: signed.token };
		},
		answeredUnavailable: (answer) => answer.kind === 'previous-link-not-opened',
		atDeadline: { kind: 'deadline-passed' },
	});
	if (run.kind === 'held') return personLinkMintRefusal(503, 'central-link-unavailable');
	// A push that met central's 503 already recovered the organization before the run's first
	// send, so the stand-in for the unopened link was answered by that recovery: mint, as the run
	// sends any first call after it (unbounded, D7).
	if (run.answer.kind === 'previous-link-not-opened' && recoveredBeforeFirstSend(run.recovery)) {
		const signed = await props.signToken(decision.claims);
		return signed.kind === 'signed'
			? {
					kind: 'minted',
					organizationId: decision.organizationId,
					token: signed.token,
					recovery: run.recovery,
				}
			: personLinkMintRefusal(503, 'signing-unavailable');
	}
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

function recoveredBeforeFirstSend(recovery: FleetCallRecovery): boolean {
	return (
		recovery.kind === 'attempted' &&
		recovery.trigger === 'push' &&
		recovery.afterRecovery?.kind === 'ready'
	);
}
