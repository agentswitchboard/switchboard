import {
	callPersonLink,
	signPersonLinkUpgradeProof,
	type PersonLinkCallOutcome,
} from '@agent-collaboration/sign-in-core';
import {
	createMemoryProofKeyStore,
	openNodePersonLink,
	signInFleetCli,
} from '@agent-collaboration/sign-in-owner-cli';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import { jointHost, jointSelected } from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import {
	setupJointFleetCli,
	type JointFleetFixture,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import { webSignInCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';

// R30 / U23 (V2) on the person link. The admin forwarding these rows once covered is gone: a
// person's call now reaches central over the person link, where sign-in authenticates the caller,
// runs the organization's guard, mints the 60-second person-link token and forwards the upgrade.
// Against real central (B2e), so central's acceptance of the minted token is part of the proof.
useControlledSignInClock();
useCentralProcessTeardown();

/**
 * U23's pinned process clock: the harness pins the process clock (which Better Auth reads) to the
 * controlled time, and the recorded core clock runs this far behind it. The person-link token
 * lives 60 s, so central still admits a token issued 30 s behind its own clock, while a time taken
 * from the process clock instead of the capability would be 30 s off.
 */
const coreClockOffsetMilliseconds = -30_000;

type LinkCall =
	| PersonLinkCallOutcome<'listOrganizationWorkspaces'>
	| { readonly kind: 'not-opened' };

/** One person link with `headers`, and one call on it. */
async function listOnLink(
	fixture: JointFleetFixture,
	headers: Readonly<Record<string, string>>,
): Promise<LinkCall> {
	const route = new URL(
		`/api/fleet/person-link/${fixture.target.organizationId}`,
		fixture.target.issuer,
	);
	route.protocol = 'ws:';
	const connection = await openNodePersonLink({ url: route.toString(), headers });
	if (connection.kind !== 'open') return { kind: 'not-opened' };
	try {
		return await callPersonLink({
			socket: connection.socket,
			call: 'listOrganizationWorkspaces',
			correlationId: fixture.io.nextId(),
			organizationId: fixture.target.organizationId,
			body: { operationId: fixture.io.nextId(), after: null, limit: 100 },
		});
	} finally {
		connection.close();
	}
}

const answeredEmpty = { kind: 'answered', answer: { workspaces: [], next: null } };

describe.runIf(jointSelected && jointHost === 'node')(
	'recorded Node host on the person link against real Tokio central (B2e)',
	() => {
		it("person link (Node host): the token's ID and times come from the recorded ID source and core clock, sign-in's own crypto mints nothing, and central admits the token", async () => {
			// Arrange
			const fixture = await setupJointFleetCli({
				nodeCapabilityRecording: { clockOffsetMilliseconds: coreClockOffsetMilliseconds },
			});
			try {
				const before = fixture.harness.capabilityRecords().length;
				const passagesBefore = fixture.joint.link.personLinks.length;
				// Act
				const answer = await listOnLink(fixture, {
					cookie: fixture.cookie,
					origin: new URL(fixture.target.issuer).origin,
				});
				// Assert: central admitted the minted token and answered on the link.
				expect(answer).toEqual(answeredEmpty);
				expect(fixture.joint.link.personLinks).toHaveLength(passagesBefore + 1);
				const records = fixture.harness.capabilityRecords().slice(before);
				// The token central received: its jti is the one ID the recorded source minted, and its
				// iat is the core clock's second, 30 s behind the process clock pinned for Better Auth.
				const claims = z
					.looseObject({
						jti: z.string(),
						iat: z.number(),
						authorization_snapshot_at_ms: z.number(),
					})
					.parse(fixture.joint.link.personLinks.at(-1)?.bearerClaims);
				expect(records.filter((record) => record.kind === 'id-minted')).toEqual([
					{ kind: 'id-minted', id: claims.jti },
				]);
				const coreNow = controlledSignInClock.now() + coreClockOffsetMilliseconds;
				expect(claims.iat).toBe(Math.floor(coreNow / 1000));
				expect(claims.iat).not.toBe(Math.floor(controlledSignInClock.now() / 1000));
				expect(claims.authorization_snapshot_at_ms).toBe(coreNow);
				const clockReads = records.flatMap((record) =>
					record.kind === 'clock-read' ? [record.now] : [],
				);
				expect(clockReads.length).toBeGreaterThan(0);
				for (const now of clockReads) expect(now).toBe(coreNow);
				// The token is signed by the provider's own signer, so no host-crypto signature,
				// randomness or key generation is recorded; the guard found the stamp current and
				// nothing pending, so it called central for nothing.
				expect(
					records.filter((record) => record.kind !== 'clock-read' && record.kind !== 'id-minted'),
				).toEqual([]);
			} finally {
				await fixture.joint.close();
			}
		});
	},
);

describe.runIf(jointSelected)('person link against real central (B2e)', () => {
	it("person link: a WebCrypto failure in the CLI proof's token digest refuses the upgrade 503 and sends nothing to central; the same credential then opens the link", async () => {
		// Arrange: the CLI's proof is signed before the fault is armed, so only sign-in's own
		// digest of the token (the proof's `ath` check) meets it.
		const fixture = await setupJointFleetCli();
		try {
			const session = await signInFleetCli({
				target: fixture.target,
				store: createMemoryProofKeyStore(webSignInCrypto),
				io: fixture.io,
			});
			const route = new URL(
				`/api/fleet/person-link/${fixture.target.organizationId}`,
				fixture.target.issuer,
			);
			const headersFor = async (): Promise<Record<string, string>> => ({
				authorization: `DPoP ${session.accessToken}`,
				dpop: await signPersonLinkUpgradeProof(webSignInCrypto, {
					key: session.key,
					htu: route.toString(),
					jti: fixture.io.nextId(),
					issuedAtSeconds: Math.floor(fixture.io.now() / 1000),
					accessToken: session.accessToken,
				}),
			});
			const faulted = await headersFor();
			const retried = await headersFor();
			const passagesBefore = fixture.joint.link.personLinks.length;
			await fixture.harness.failNextWebCryptoDigestOf(
				new TextEncoder().encode(session.accessToken),
			);
			// Act
			const refused = await listOnLink(fixture, faulted);
			const passagesAfterFault = fixture.joint.link.personLinks.length;
			const opened = await listOnLink(fixture, retried);
			// Assert: the fault fired in sign-in, the upgrade opened nothing and reached no central.
			expect(await fixture.harness.webCryptoDigestFailureState()).toBe('fired');
			expect(refused).toEqual({ kind: 'not-opened' });
			expect(passagesAfterFault).toBe(passagesBefore);
			expect(opened).toEqual(answeredEmpty);
			expect(fixture.joint.link.personLinks).toHaveLength(passagesBefore + 1);
		} finally {
			await fixture.joint.close();
		}
	});
});
