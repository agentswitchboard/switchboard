import {
	decodePersonLinkReply,
	personLinkPathPrefix,
	signPersonLinkUpgradeProof,
	type PersonLinkSocketEvent,
} from '@agent-collaboration/sign-in-core';
import {
	createMemoryProofKeyStore,
	openNodePersonLink,
	signInFleetCli,
	type FleetCliSession,
} from '@agent-collaboration/sign-in-owner-cli';
import { describe, expect, it } from 'vitest';

import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import { jointSelected } from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	setupJointFleetCli,
	type JointFleetFixture,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import { webSignInCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';

import {
	personLinkNumberFieldVariants,
	rawPersonLinkCallFrame,
	type PersonLinkBodyVariant,
} from './person-link-call-bodies';

useControlledSignInClock();
useCentralProcessTeardown();

/** What central did with one frame: answered it, refused it by tag, or closed the link. */
type CentralDisposition =
	| { readonly kind: 'answered' }
	| { readonly kind: 'refused'; readonly reason: string }
	| { readonly kind: 'closed'; readonly code: number }
	| { readonly kind: 'protocol-violation'; readonly detail: string };

/** One fresh person link for the CLI session, through the selected host to real central. */
async function sendOnFreshLink(props: {
	readonly fixture: JointFleetFixture;
	readonly session: FleetCliSession;
	readonly variant: PersonLinkBodyVariant;
}): Promise<CentralDisposition> {
	const { fixture, session, variant } = props;
	const route = new URL(
		`${personLinkPathPrefix}${fixture.target.organizationId}`,
		fixture.target.issuer,
	);
	const link = new URL(route);
	link.protocol = 'ws:';
	const connection = await openNodePersonLink({
		url: link.toString(),
		headers: {
			authorization: `DPoP ${session.accessToken}`,
			dpop: await signPersonLinkUpgradeProof(webSignInCrypto, {
				key: session.key,
				htu: route.toString(),
				jti: fixture.io.nextId(),
				issuedAtSeconds: Math.floor(fixture.io.now() / 1000),
				accessToken: session.accessToken,
			}),
		},
	});
	if (connection.kind !== 'open') throw new Error('The person link did not open');
	try {
		const correlationId = fixture.io.nextId();
		connection.socket.send(
			rawPersonLinkCallFrame({
				call: variant.call,
				correlationId,
				organizationId: fixture.target.organizationId,
				body: variant.body,
			}),
		);
		const event: PersonLinkSocketEvent = await connection.socket.next();
		if (event.kind === 'closed') return { kind: 'closed', code: event.code };
		const reply = decodePersonLinkReply({
			call: variant.call,
			correlationId,
			organizationId: fixture.target.organizationId,
			text: event.text,
		});
		switch (reply.kind) {
			case 'answered':
				return { kind: 'answered' };
			case 'refused':
				return { kind: 'refused', reason: reply.reason.kind };
			case 'reconnect':
				return { kind: 'closed', code: reply.code };
			case 'protocol-violation':
				return { kind: 'protocol-violation', detail: reply.detail };
			default:
				return reply satisfies never;
		}
	} finally {
		connection.close();
	}
}

describe.runIf(jointSelected)('person-link call bodies against real central (B2e)', () => {
	it('central answers an in-range limit and closes the link (1008) on an out-of-range or mistyped one sent past the encoder', async (): Promise<void> => {
		// Arrange
		const fixture = await setupJointFleetCli();
		try {
			const session = await signInFleetCli({
				target: fixture.target,
				store: createMemoryProofKeyStore(webSignInCrypto),
				io: fixture.io,
			});
			const variants = personLinkNumberFieldVariants(() => fixture.io.nextId());
			// Act: each body on its own link, so a link central ends cannot hide the next answer.
			const dispositions: { readonly label: string; readonly disposition: CentralDisposition }[] =
				[];
			for (const variant of variants)
				dispositions.push({
					label: `${variant.call} ${variant.mutation}:${String(variant.value)}`,
					disposition: await sendOnFreshLink({ fixture, session, variant }),
				});
			// Assert: in range, central answers; out of range or mistyped, central ends the link with
			// a policy-violation close (1008) and answers nothing, on Tokio and workerd alike.
			expect(dispositions).toEqual(
				variants.map((variant) => ({
					label: `${variant.call} ${variant.mutation}:${String(variant.value)}`,
					disposition: variant.inRange ? { kind: 'answered' } : { kind: 'closed', code: 1008 },
				})),
			);
		} finally {
			await fixture.joint.close();
		}
	});
});
