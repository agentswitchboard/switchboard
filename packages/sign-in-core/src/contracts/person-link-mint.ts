import { z } from 'zod';

import type { PersonLinkClient } from '#sign-in-core/contracts/person-link-token';

/**
 * Sign-in mints person-link tokens and serves no WebSocket. A client posts to its surface's mint
 * route, then dials central's own route for that surface directly, carrying the token as a
 * subprotocol entry. These are the shapes both ends of the mint share.
 */

/** The one subprotocol central names in its 101; the bearer entry beside it is never echoed. */
export const personLinkSubprotocol = 'switchboard.v1';

/** `/api/fleet/organizations/{organization}/ws/{web|cli}-token`, sign-in's two mint routes. */
export function personLinkTokenPath(props: {
	readonly organizationId: string;
	readonly client: PersonLinkClient;
}): string {
	return `/api/fleet/organizations/${props.organizationId}/ws/${props.client}-token`;
}

/** Any path of the mint-route family; the route itself refuses an organization it cannot parse. */
const personLinkTokenPathPattern = /^\/api\/fleet\/organizations\/([^/]+)\/ws\/([^/]+)-token$/u;

/** Which mint route a path names, with its organization segment still unparsed. */
export function matchPersonLinkTokenPath(pathname: string):
	| {
			readonly kind: 'mint';
			readonly client: PersonLinkClient;
			readonly organizationSegment: string;
	  }
	| { readonly kind: 'family-only' }
	| null {
	const match = personLinkTokenPathPattern.exec(pathname);
	if (match === null) return null;
	const [, organizationSegment, client] = match;
	if (organizationSegment === undefined) return null;
	return client === 'web' || client === 'cli'
		? { kind: 'mint', client, organizationSegment }
		: { kind: 'family-only' };
}

/** Central's own route for one surface, under the configured person-link origin. */
export function centralPersonLinkUrl(props: {
	readonly centralWebSocketOrigin: string;
	readonly organizationId: string;
	readonly client: PersonLinkClient;
}): string {
	return `${props.centralWebSocketOrigin}/v1/organizations/${props.organizationId}/ws/${props.client}`;
}

/** The two subprotocol entries a client offers: the protocol and its bearer. */
export function personLinkSubprotocols(token: string): readonly [string, string] {
	return [personLinkSubprotocol, `bearer.${token}`];
}

/**
 * The mint request body. `previousAttempt: 'not-opened'` says the client's last link, opened with
 * a token from this route, did not open. Neither a browser nor the CLI sees a refused upgrade's
 * status, so this is how central's 503 (it holds no standing for the organization) reaches the
 * organization's guard run: sign-in probes central and, only if central answers that it holds
 * nothing, sets the organization up again before it mints (WS7 recovery, R-retrysignal).
 */
export const personLinkTokenRequestSchema = z.strictObject({
	previousAttempt: z.literal('not-opened').optional(),
});
export type PersonLinkTokenRequest = z.infer<typeof personLinkTokenRequestSchema>;

/**
 * The mint's answer, exactly these two keys (Lead, 29 Nov: spec section 4, and the Rust client's
 * `deny_unknown_fields` decode): a token for one dial of `url`, offered with
 * `personLinkSubprotocols(token)`.
 */
export const personLinkTokenAnswerSchema = z.strictObject({
	token: z.string().min(1),
	url: z.url(),
});
export type PersonLinkTokenAnswer = z.infer<typeof personLinkTokenAnswerSchema>;
