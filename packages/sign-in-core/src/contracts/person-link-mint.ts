import { z } from 'zod';

import type { PersonLinkClient } from '#sign-in-core/contracts/person-link-token';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';

/**
 * Sign-in mints person-link tokens and serves no WebSocket. A client posts to its surface's mint
 * route, then dials central's own route for that surface directly, carrying the token as a
 * subprotocol entry. These are the shapes both ends of the mint share.
 */

/** The one subprotocol central names in its 101; the bearer entry beside it is never echoed. */
export const personLinkSubprotocol = 'switchboard.v1';

/** The exact sign-in path to which a non-browser client's proof is bound. */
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
	return client === 'web' || client === 'cli' || client === 'tui-gateway'
		? { kind: 'mint', client, organizationSegment }
		: { kind: 'family-only' };
}

/** Central's own route for one surface, under the configured person-link origin. */
export function centralPersonLinkUrl(props: {
	readonly centralWebSocketOrigin: string;
	readonly organizationId: string;
	readonly client: PersonLinkClient;
}): string {
	const centralRoute = props.client === 'web' ? 'web' : 'cli';
	return `${props.centralWebSocketOrigin}/v1/organizations/${props.organizationId}/ws/${centralRoute}`;
}

/** The hosts a client may reach in cleartext `ws:`: this machine's own loopback, in tests. */
const loopbackWebSocketHostnames: ReadonlySet<string> = new Set([
	'localhost',
	'127.0.0.1',
	'[::1]',
]);

/** Whether a client may dial this WebSocket address: `wss:`, or `ws:` only on a loopback host. */
export function isDialableWebSocketAddress(address: URL): boolean {
	return (
		address.protocol === 'wss:' ||
		(address.protocol === 'ws:' && loopbackWebSocketHostnames.has(address.hostname))
	);
}

/**
 * The WebSocket origin central serves its person links on, from its public origin: `https:`
 * becomes `wss:`, and `http:` becomes `ws:` only on a loopback host. A public cleartext origin, or
 * anything that is not an origin, has none.
 */
export function centralWebSocketOriginFor(centralPublicOrigin: string): string | null {
	let address: URL;
	try {
		address = new URL(centralPublicOrigin);
	} catch {
		return null;
	}
	if (address.origin !== centralPublicOrigin) return null;
	if (address.protocol === 'https:') return `wss://${address.host}`;
	if (address.protocol === 'http:' && loopbackWebSocketHostnames.has(address.hostname))
		return `ws://${address.host}`;
	return null;
}

/**
 * Whether a mint answer's `url` is exactly central's route for this organization and surface,
 * under an origin a client may dial: no credentials, query or fragment, not even an empty `?` or
 * `#`. A client dials nothing else with a minted token.
 */
export function isDialablePersonLinkUrl(props: {
	readonly url: string;
	readonly organizationId: string;
	readonly client: PersonLinkClient;
}): boolean {
	let address: URL;
	try {
		address = new URL(props.url);
	} catch {
		return false;
	}
	return (
		isDialableWebSocketAddress(address) &&
		props.url ===
			centralPersonLinkUrl({
				centralWebSocketOrigin: address.origin,
				organizationId: props.organizationId,
				client: props.client,
			})
	);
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

// The browser imports this contract, so it must not pull in the server's claims validators.
export const canonicalTargetMachineIdSchema = uuid7Schema.refine(
	(value) => value === value.toLowerCase(),
	'The target machine ID must be a canonical lowercase UUIDv7',
);

/** Only the gateway pins its link to a machine, including on a recovery mint. */
export const tuiGatewayLinkTokenRequestSchema = personLinkTokenRequestSchema.extend({
	targetMachineId: canonicalTargetMachineIdSchema,
});
export type TuiGatewayLinkTokenRequest = z.infer<typeof tuiGatewayLinkTokenRequestSchema>;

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
