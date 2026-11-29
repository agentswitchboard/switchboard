import {
	personLinkSubprotocols,
	personLinkTokenAnswerSchema,
	personLinkTokenPath,
	signPersonLinkTokenProof,
	type PersonLinkTokenAnswer,
	type PersonLinkTokenRequest,
} from '@agent-collaboration/sign-in-core';

import type { FleetTarget } from '#sign-in-owner-cli/auth-target';
import type { FleetCliIo, FleetCliSession } from '#sign-in-owner-cli/fleet/fleet-credential';
import type { PersonLinkConnection } from '#sign-in-owner-cli/fleet/person-link-connection';

interface CliPersonLinkProps {
	readonly target: FleetTarget;
	readonly session: FleetCliSession;
	readonly io: FleetCliIo;
}

/**
 * Opens the owner's person link to central: mints a CLI person-link token at sign-in's
 * `/ws/cli-token` with the person-fleet DPoP credential (a fresh POST proof bound to the token by
 * `ath`), then dials central's `/ws/cli` from the answer with the token as a subprotocol entry.
 * The mint goes over Node's HTTP client, never `fetch`, which adds `Sec-Fetch-Mode` that the
 * mint refuses as a browser context.
 * Sign-in sees the credential and never the socket; central sees only the short token.
 *
 * A link that does not open is reported on one more mint (`previousAttempt: 'not-opened'`, with
 * its own proof), which lets sign-in recover an organization central forgot, and dialled once
 * more. A refused mint, or a second link that does not open, is `not-opened`: nothing retries
 * again (D7: the deadline lives in sign-in's mint).
 */
export async function openCliPersonLink(props: CliPersonLinkProps): Promise<PersonLinkConnection> {
	const first = await mintAndDial(props, {});
	if (first.kind !== 'link-not-opened') return first.connection;
	const second = await mintAndDial(props, { previousAttempt: 'not-opened' });
	return second.kind === 'link-not-opened' ? { kind: 'not-opened' } : second.connection;
}

type MintAndDial =
	| { readonly kind: 'settled'; readonly connection: PersonLinkConnection }
	/** The mint answered a token, and the link dialled with it did not open. */
	| { readonly kind: 'link-not-opened' };

async function mintAndDial(
	props: CliPersonLinkProps,
	request: PersonLinkTokenRequest,
): Promise<MintAndDial> {
	const answer = await mintCliToken(props, request);
	if (answer === null) return { kind: 'settled', connection: { kind: 'not-opened' } };
	const connection = await props.io.openPersonLink({
		url: answer.url,
		protocols: personLinkSubprotocols(answer.token),
	});
	return connection.kind === 'open' ? { kind: 'settled', connection } : { kind: 'link-not-opened' };
}

async function mintCliToken(
	props: CliPersonLinkProps,
	request: PersonLinkTokenRequest,
): Promise<PersonLinkTokenAnswer | null> {
	const route = new URL(
		personLinkTokenPath({ organizationId: props.target.organizationId, client: 'cli' }),
		props.target.issuer,
	).toString();
	try {
		const proof = await signPersonLinkTokenProof(props.io.crypto, {
			key: props.session.key,
			htu: route,
			jti: props.io.nextId(),
			issuedAtSeconds: Math.floor(props.io.now() / 1000),
			accessToken: props.session.accessToken,
		});
		const answered = await props.io.postJson(route, {
			headers: {
				authorization: `DPoP ${props.session.accessToken}`,
				dpop: proof,
				'content-type': 'application/json',
			},
			body: JSON.stringify(request),
		});
		if (answered.status !== 200) return null;
		const parsed = personLinkTokenAnswerSchema.safeParse(answered.body);
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}
