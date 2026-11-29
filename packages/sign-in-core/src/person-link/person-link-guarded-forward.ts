import type { PersonLinkTokenClaims } from '#sign-in-core/contracts/person-link-token';
import type { RunOrganizationFleetCall } from '#sign-in-core/organizations/organization-fleet-call';
import {
	personLinkRefusal,
	type PersonLinkRefusal,
	type PersonLinkRouteOutcome,
	type PersonLinkSigning,
} from '#sign-in-core/person-link/person-link-route';

/** What one send of an authorized upgrade got: central's answer, or why there is none. */
export type PersonLinkSendAnswer =
	| { readonly kind: 'answered'; readonly response: Response }
	| { readonly kind: 'signing-unavailable' }
	| { readonly kind: 'link-unavailable' };

/** The upgrade's end: central's own answer to it, or sign-in's refusal. */
export type PersonLinkUpgradeResult =
	| { readonly kind: 'forwarded'; readonly response: Response }
	| PersonLinkRefusal;

/**
 * An authorized person-link upgrade is a sign-in to Fleet call (Lead, Option A): it goes through
 * the organization's guard run like every other one, in the order authenticate (the decision),
 * guard, sign, forward. A refused decision never runs the guard. A guard that keeps the call back
 * answers 503 `central-link-unavailable`, with nothing signed or forwarded. After central's own
 * 503 the run may recover the organization and send once more; that retry signs again and carries
 * the run's deadline to the link (R-retrysignal).
 */
export async function forwardGuardedPersonLink(props: {
	readonly decision: PersonLinkRouteOutcome;
	readonly runFleetCall: RunOrganizationFleetCall;
	readonly signToken: (claims: PersonLinkTokenClaims) => Promise<PersonLinkSigning>;
	/** Carries the upgrade with this token to central; `signal` is set only on the retry. */
	readonly forward: (upgrade: {
		readonly token: string;
		readonly signal: AbortSignal | null;
	}) => Promise<Response>;
}): Promise<PersonLinkUpgradeResult> {
	const { decision } = props;
	if (decision.kind === 'refuse') return decision;
	const run = await props.runFleetCall<PersonLinkSendAnswer>({
		organizationId: decision.organizationId,
		send: async (retry) => {
			const signed = await props.signToken(decision.claims);
			if (signed.kind === 'unavailable') return { kind: 'signing-unavailable' };
			// The run already answered at its deadline while this was signed: nothing goes to central.
			if (retry?.signal.aborted === true) return { kind: 'link-unavailable' };
			try {
				const response = await props.forward({
					token: signed.token,
					signal: retry === null ? null : retry.signal,
				});
				return { kind: 'answered', response };
			} catch {
				return { kind: 'link-unavailable' };
			}
		},
		// Central's own 503 is what an organization central has forgotten answers.
		answeredUnavailable: (answer) => answer.kind === 'answered' && answer.response.status === 503,
		atDeadline: { kind: 'link-unavailable' },
	});
	if (run.kind === 'held') return personLinkRefusal(503, 'central-link-unavailable');
	switch (run.answer.kind) {
		case 'answered':
			return { kind: 'forwarded', response: run.answer.response };
		case 'signing-unavailable':
			return personLinkRefusal(503, 'signing-unavailable');
		case 'link-unavailable':
			return personLinkRefusal(503, 'central-link-unavailable');
		default:
			return run.answer satisfies never;
	}
}
