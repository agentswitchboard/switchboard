import { createHash } from 'node:crypto';

import {
	epochMillisecondsSchema,
	organization,
	personOrganizationAuthorizationRevisions as personFence,
} from '@agent-collaboration/sign-in-core';
import {
	createMemoryProofKeyStore,
	requireFleetTarget,
	signInFleetCli,
} from '@agent-collaboration/sign-in-owner-cli';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import {
	observeCentral,
	type CentralObservation,
} from '#sign-in-test-support/test-fixtures/b2e/central-observation';
import type { JointFixture } from '#sign-in-test-support/test-fixtures/b2e/joint-fixture';
import {
	jointHost,
	jointSelected,
	startSelectedJoint,
} from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import type { LinkRequestMatch } from '#sign-in-test-support/test-fixtures/b2e/link-fault-proxy';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import {
	openDirectPersonLink,
	type DirectOpenTrace,
	type PersonLinkCredential,
} from '#sign-in-test-support/test-fixtures/direct-person-link';
import { fleetCliIoFor } from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { signInConfirmedPeopleBrowser } from '#sign-in-test-support/test-fixtures/people-browser-login';
import { webPersonProofCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';
import {
	armRenewalDeadline,
	releaseDeadlineBarrier,
	setRenewalDeadlineBarrier,
} from '#sign-in-test-support/test-fixtures/renewal-deadline-proof';

useControlledSignInClock();
// A case whose `finally` never runs leaves its central process running; this file's teardown ends it.
useCentralProcessTeardown();
const ownerEmail = 'owner@example.invalid';

/*
 * The fleet-call guard on the person-link mint (Lead, Option A), against real central on the
 * selected B2e pairing. Every authorized mint first runs the organization's guard (the stamp
 * step, then pending revisions) under one D7 budget. A guard that keeps the call back answers 503
 * `central-link-unavailable` and mints nothing, so no link reaches central's routes. The client's
 * own dial is the call's first send; when central answers it 503, the client mints once more
 * saying so, and that mint's run recovers the organization inside its deadline before it mints.
 */

interface Owned {
	readonly joint: JointFixture;
	readonly organizationId: string;
	readonly ownerId: string;
	readonly ownerCookie: string;
	readonly now: () => number;
}

/** The owner signs in, creates the organization (provisioned over the real link) and bootstraps. */
async function ownerReady(): Promise<Owned> {
	const now = controlledSignInClock.now();
	const joint = await startSelectedJoint({
		authenticatorClock: { now: () => epochMillisecondsSchema.parse(now) },
	});
	try {
		const { harness } = joint;
		const ownerId = await signInConfirmedPeopleBrowser({ harness, email: ownerEmail });
		const organizationId = await ensureLocalOwnerOrganization({
			auth: harness.auth,
			database: harness.database,
		});
		const bootstrap = await harness.auth('/api/auth/owner/bootstrap', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		});
		expect(bootstrap.status).toBe(200);
		await harness.settleDeferredWork();
		return { joint, organizationId, ownerId, ownerCookie: harness.cookie(), now: () => now };
	} catch (error) {
		await joint.close();
		throw error;
	}
}

async function credentialFor(owned: Owned, kind: 'cli' | 'web'): Promise<PersonLinkCredential> {
	if (kind === 'web') return { kind, cookie: owned.ownerCookie };
	const { harness } = owned.joint;
	const session = await signInFleetCli({
		target: requireFleetTarget({ ...harness.target, organizationId: owned.organizationId }),
		store: createMemoryProofKeyStore(webPersonProofCrypto),
		io: fleetCliIoFor({ harness, cookie: owned.ownerCookie, now: owned.now, sent: [] }),
	});
	return { kind, session };
}

/**
 * One open as the island and the CLI do it: mint, dial central directly, and after an unopened
 * dial mint once more saying so. The link is closed at once; the trace is what the case reads.
 */
async function openOnce(owned: Owned, credential: PersonLinkCredential): Promise<DirectOpenTrace> {
	const { link, trace } = await openDirectPersonLink({
		issuer: owned.joint.harness.issuer,
		organizationId: owned.organizationId,
		credential,
		nowMilliseconds: owned.now,
		nextId: () => controlledSignInIds.nextId(),
	});
	if (link.kind === 'open') link.close();
	return trace;
}

/** The guard kept the mint back: 503 `central-link-unavailable`, no token and no dial. */
const withheld: DirectOpenTrace = {
	mints: [503],
	dials: [],
	refusal: { error: 'central-link-unavailable' },
};
const opened: DirectOpenTrace = { mints: [200], dials: ['opened'], refusal: null };

/** How many dials reached central's public routes since `from`. */
const passagesSince = (owned: Owned, from: number): number =>
	owned.joint.publicLink.passages.length - from;

const isProvisioningSend: LinkRequestMatch = ({ path }) =>
	path === '/internal/organization-provisioning';

/** Each link exchange since `from`, named by route and what happened to it. */
function linkSince(owned: Owned, from: number): readonly string[] {
	const names: Readonly<Record<string, string>> = {
		'/internal/organization-statement-digest': 'digest',
		'/internal/organization-provisioning': 'setup',
		'/internal/organization-authorization-revisions': 'push',
	};
	return owned.joint.link.events
		.slice(from)
		.map(
			(event) =>
				`${names[event.path] ?? event.path}:${event.kind === 'forwarded' ? String(event.status) : event.kind}`,
		);
}

/** One part of a compact JWS, decoded here and not by any producer or consumer under test. */
function jwsPart(statement: string, index: 0 | 1): Record<string, unknown> {
	return z
		.record(z.string(), z.unknown())
		.parse(
			JSON.parse(Buffer.from(statement.split('.')[index] ?? '', 'base64url').toString('utf8')),
		);
}

/** Sign-in's record names central's own stored stamp, with `expiresAt` set as the case needs. */
async function holdStampRecord(owned: Owned, expiresAt: number): Promise<CentralObservation> {
	const observed = await observeCentral(owned.joint, owned.organizationId);
	const statement = observed.statement ?? '';
	const updated = await owned.joint.harness.database
		.update(organization)
		.set({
			fleetState: 'ready',
			fleetStampDigest: createHash('sha512').update(statement).digest('hex'),
			fleetStampExpiresAt: expiresAt,
			fleetStampSigningKeyId: z.string().parse(jwsPart(statement, 0)['kid']),
			fleetStampSent: null,
		})
		.where(eq(organization.id, owned.organizationId))
		.returning({ id: organization.id });
	expect(updated).toHaveLength(1);
	return observed;
}

const nowSeconds = (owned: Owned): number => Math.floor(owned.now() / 1000);
const pairingLabel =
	jointHost === 'node' ? 'Node sign-in + Tokio central' : 'workerd sign-in + workerd central';

describe.runIf(jointSelected)(`person-link fleet-call guard on the mint, ${pairingLabel}`, () => {
	it.each(['cli', 'web'] as const)(
		'expired stamp (%s): with the renewal unanswered the mint is withheld with 503 and no link reaches central; once the re-sent renewal lands, the next mint answers a token whose link central opens',
		async (kind): Promise<void> => {
			// Arrange: sign-in's record names central's stamp as expired, with nothing in doubt.
			const owned = await ownerReady();
			try {
				const credential = await credentialFor(owned, kind);
				const before = await holdStampRecord(owned, nowSeconds(owned) - 1);
				const eventsBefore = owned.joint.link.events.length;
				const passagesBefore = owned.joint.publicLink.passages.length;
				// Central applies the first renewal, but its reply never reaches sign-in.
				const lost = owned.joint.link.dropReplyOfNext(isProvisioningSend);
				// Act
				const first = await openOnce(owned, credential);
				await lost.dropped;
				const passagesWhileWithheld = passagesSince(owned, passagesBefore);
				const second = await openOnce(owned, credential);
				// Assert: withheld, then out; the renewal was re-sent byte for byte and applied once.
				expect(first).toEqual(withheld);
				expect(passagesWhileWithheld).toBe(0);
				expect(second).toEqual(opened);
				expect(passagesSince(owned, passagesBefore)).toBe(1);
				const renewals = owned.joint.link.events
					.slice(eventsBefore)
					.filter((event) => event.path === '/internal/organization-provisioning');
				expect(renewals.map((event) => event.kind)).toEqual(['reply-dropped', 'forwarded']);
				expect(renewals[1]?.bodySha256).toBe(renewals[0]?.bodySha256);
				const after = await observeCentral(owned.joint, owned.organizationId);
				expect(after.records.filter((record) => record.kind === 'stampRenewed')).toHaveLength(
					before.records.filter((record) => record.kind === 'stampRenewed').length + 1,
				);
			} finally {
				await owned.joint.close();
			}
		},
	);

	it('D7 renewal deadline: a renewal central never answers ends at its deadline; with nothing pending the mint over a valid stamp still answers a token, and over an expired one it is withheld', async (): Promise<void> => {
		// Arrange: no pending revisions; the stamp is valid with 59 days left, so it is due.
		const owned = await ownerReady();
		const { harness } = owned.joint;
		const prefix = `person-link-deadline-${controlledSignInIds.nextId()}`;
		const holds: (() => void)[] = [];
		try {
			const credential = await credentialFor(owned, 'cli');
			const delivered = await harness.auth('/__auth-proof/organization-fleet-call', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ organizationId: owned.organizationId }),
			});
			expect(await delivered.json()).toMatchObject({ revisions: { kind: 'delivered' } });
			await holdStampRecord(owned, nowSeconds(owned) + 59 * 86_400);
			await setRenewalDeadlineBarrier(harness, prefix);
			const passagesBefore = owned.joint.publicLink.passages.length;
			const eventsBefore = owned.joint.link.events.length;
			// Act 1: central never sees the renewal; its deadline fires once the send is held.
			const firstHold = owned.joint.link.holdNext(isProvisioningSend);
			holds.push(firstHold.release);
			await armRenewalDeadline(harness, prefix, owned.organizationId);
			const overValid = openOnce(owned, credential);
			await firstHold.entered;
			await releaseDeadlineBarrier(harness, prefix, owned.organizationId);
			const overValidStamp = await overValid;
			const passagesAfterValid = passagesSince(owned, passagesBefore);
			// Act 2: the same, over a stamp that has expired.
			await holdStampRecord(owned, nowSeconds(owned) - 1);
			const secondHold = owned.joint.link.holdNext(isProvisioningSend);
			holds.push(secondHold.release);
			await armRenewalDeadline(harness, prefix, owned.organizationId);
			const overExpired = openOnce(owned, credential);
			await secondHold.entered;
			await releaseDeadlineBarrier(harness, prefix, owned.organizationId);
			const overExpiredStamp = await overExpired;
			// Assert
			expect(overValidStamp).toEqual(opened);
			expect(passagesAfterValid).toBe(1);
			expect(overExpiredStamp).toEqual(withheld);
			expect(passagesSince(owned, passagesBefore)).toBe(1);
			expect(linkSince(owned, eventsBefore)).toEqual(['setup:held', 'setup:held']);
		} finally {
			await setRenewalDeadlineBarrier(harness, null);
			for (const release of holds) release();
			await owned.joint.close();
		}
	});

	it.each(['cli', 'web'] as const)(
		"central restarts empty (%s; R-notdue, R-floors): the client's dial meets central's own 503; its next mint says so, sign-in probes none, sets the organization up again, pushes its floors again with the organization fence first, and the second dial is admitted",
		async (kind): Promise<void> => {
			// Arrange: steady state, provisioned with its floors pushed; the stamp is not due.
			const owned = await ownerReady();
			try {
				const credential = await credentialFor(owned, kind);
				const before = await observeCentral(owned.joint, owned.organizationId);
				expect(before.organizationFloor).not.toBeNull();
				const pairs = await owned.joint.harness.database
					.select({
						personId: personFence.personId,
						revision: personFence.revision,
						state: personFence.state,
					})
					.from(personFence)
					.where(eq(personFence.organizationId, owned.organizationId));
				expect(pairs.length).toBeGreaterThan(0);
				await owned.joint.restartCentralEmpty();
				const eventsBefore = owned.joint.link.events.length;
				const passagesBefore = owned.joint.publicLink.passages.length;
				const pushes = owned.joint.link.captureReplies(
					({ path }) => path === '/internal/organization-authorization-revisions',
				);
				const pushedKinds: string[] = [];
				owned.joint.link.captureReplies(({ path, body }) => {
					if (path === '/internal/organization-authorization-revisions')
						pushedKinds.push(z.looseObject({ kind: z.string() }).parse(body).kind);
					return false;
				});
				// Act: the first open after the restart.
				const answered = await openOnce(owned, credential);
				// Assert: the first dial met central's 503; the one recovery mint's link opened.
				expect(answered).toEqual({
					mints: [200, 200],
					dials: ['not-opened', 'opened'],
					refusal: null,
				});
				expect(
					owned.joint.publicLink.passages
						.slice(passagesBefore)
						.map((passage) => [passage.route, passage.status]),
				).toEqual([
					[kind, 503],
					[kind, 101],
				]);
				expect(linkSince(owned, eventsBefore)).toEqual([
					'digest:404',
					'setup:200',
					'digest:200',
					...Array.from({ length: 1 + pairs.length }, () => 'push:200'),
				]);
				expect(pushes).toHaveLength(1 + pairs.length);
				expect(pushedKinds[0]).toBe('organization');
				const after = await observeCentral(owned.joint, owned.organizationId);
				expect(jwsPart(after.statement ?? '', 1)['replaces']).toBeUndefined();
				expect(
					after.records.filter((record) => record.kind === 'organizationProvisioned'),
				).toHaveLength(1);
				expect(after.organizationFloor).toMatchObject({ state: 'active' });
				for (const pair of pairs)
					expect(after.personFloors).toContainEqual(
						expect.objectContaining({
							personId: pair.personId,
							revision: pair.revision,
							state: pair.state,
						}),
					);
				expect(
					await owned.joint.harness.database
						.select({
							digest: organization.fleetStampDigest,
							sent: organization.fleetStampSent,
						})
						.from(organization)
						.where(eq(organization.id, owned.organizationId)),
				).toEqual([
					{
						digest: createHash('sha512')
							.update(after.statement ?? '')
							.digest('hex'),
						sent: null,
					},
				]);
			} finally {
				await owned.joint.close();
			}
		},
	);

	it.each(['cli', 'web'] as const)(
		"R-retrysignal (%s): after an emptied central's 503, the recovery mint's fresh setup is held past the run's deadline; the mint answers 503 at the deadline, mints nothing, and no second dial is made",
		async (kind): Promise<void> => {
			// Arrange: central restarts empty; the recovery's setup is held at the link, and the run's
			// deadline fires once that request waits at the barrier.
			const owned = await ownerReady();
			const { harness } = owned.joint;
			const prefix = `person-link-retry-${controlledSignInIds.nextId()}`;
			const setupHold = owned.joint.link.holdNext(isProvisioningSend);
			try {
				const credential = await credentialFor(owned, kind);
				await owned.joint.restartCentralEmpty();
				await setRenewalDeadlineBarrier(harness, prefix);
				await armRenewalDeadline(harness, prefix, owned.organizationId);
				const passagesBefore = owned.joint.publicLink.passages.length;
				const eventsBefore = owned.joint.link.events.length;
				// Act: the dial meets the 503; the recovery mint's setup waits until the deadline.
				const pending = openOnce(owned, credential);
				// An open that ended before the recovery's setup was sent ends the case with what came.
				const held = await Promise.race([
					setupHold.entered.then((): true => true),
					pending.then((): false => false),
				]);
				expect(held ? 'the recovery setup reached the link' : await pending).toBe(
					'the recovery setup reached the link',
				);
				await releaseDeadlineBarrier(harness, prefix, owned.organizationId);
				const answered = await pending;
				// Assert: the mint ended at its deadline with no token; only the first dial was made.
				expect(answered).toEqual({
					mints: [200, 503],
					dials: ['not-opened'],
					refusal: { error: 'central-link-unavailable' },
				});
				expect(
					owned.joint.publicLink.passages
						.slice(passagesBefore)
						.map((passage) => [passage.route, passage.status]),
				).toEqual([[kind, 503]]);
				expect(linkSince(owned, eventsBefore)).toEqual(['digest:404', 'setup:held']);
			} finally {
				await setRenewalDeadlineBarrier(harness, null);
				setupHold.release();
				await owned.joint.close();
			}
		},
	);
});
