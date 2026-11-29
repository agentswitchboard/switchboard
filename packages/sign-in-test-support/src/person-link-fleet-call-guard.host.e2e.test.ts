import { createHash } from 'node:crypto';
import { request as sendHttpRequest } from 'node:http';

import {
	epochMillisecondsSchema,
	organization,
	personLinkPathPrefix,
	personOrganizationAuthorizationRevisions as personFence,
	signPersonLinkUpgradeProof,
} from '@agent-collaboration/sign-in-core';
import {
	createMemoryProofKeyStore,
	requireFleetTarget,
	signInFleetCli,
	type FleetCliSession,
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
import { fleetCliIoFor } from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { signInConfirmedPeopleBrowser } from '#sign-in-test-support/test-fixtures/people-browser-login';
import { webSignInCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';
import {
	armRenewalDeadline,
	releaseDeadlineBarrier,
	retrySignalObservations,
	setRenewalDeadlineBarrier,
	setRetryDeadlineBarrier,
} from '#sign-in-test-support/test-fixtures/renewal-deadline-proof';

useControlledSignInClock();
// A case whose `finally` never runs leaves its central process running; this file's teardown ends it.
useCentralProcessTeardown();
const ownerEmail = 'owner@example.invalid';

/*
 * The fleet-call guard on the person link (Lead, Option A), against real central on the selected
 * B2e pairing. Every accepted upgrade first runs the organization's guard (the stamp step, then
 * pending revisions) under one D7 budget. A guard that keeps the call back answers 503
 * `central-link-unavailable`, and nothing reaches central's person route. After central's own 503
 * the run recovers the organization and retries once, carrying its deadline to the link.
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

/** One credential the person-link route accepts: the CLI's DPoP token, or the browser's cookie. */
type PersonCredential =
	| { readonly kind: 'cli'; readonly session: FleetCliSession }
	| { readonly kind: 'browser'; readonly cookie: string };

async function credentialFor(owned: Owned, kind: 'cli' | 'browser'): Promise<PersonCredential> {
	if (kind === 'browser') return { kind, cookie: owned.ownerCookie };
	const { harness } = owned.joint;
	const session = await signInFleetCli({
		target: requireFleetTarget({ ...harness.target, organizationId: owned.organizationId }),
		store: createMemoryProofKeyStore(webSignInCrypto),
		io: fleetCliIoFor({ harness, cookie: owned.ownerCookie, now: owned.now, sent: [] }),
	});
	return { kind, session };
}

type UpgradeAnswer =
	| { readonly kind: 'opened' }
	| { readonly kind: 'refused'; readonly status: number; readonly body: unknown };

/**
 * One upgrade to the public person-link route through the harness edge, read by Node's HTTP/1.1
 * parser, so a refusal's status and body are seen. A 101 is central's own: sign-in only pipes it.
 */
async function upgradePersonLink(
	owned: Owned,
	credential: PersonCredential,
): Promise<UpgradeAnswer> {
	const { issuer } = owned.joint.harness;
	const route = new URL(`${personLinkPathPrefix}${owned.organizationId}`, issuer);
	const headers: Record<string, string> =
		credential.kind === 'browser'
			? { cookie: credential.cookie, origin: new URL(issuer).origin }
			: {
					authorization: `DPoP ${credential.session.accessToken}`,
					dpop: await signPersonLinkUpgradeProof(webSignInCrypto, {
						key: credential.session.key,
						htu: route.toString(),
						jti: controlledSignInIds.nextId(),
						issuedAtSeconds: Math.floor(owned.now() / 1000),
						accessToken: credential.session.accessToken,
					}),
				};
	return new Promise<UpgradeAnswer>((resolveAnswer, rejectAnswer): void => {
		const outgoing = sendHttpRequest(route, {
			agent: false,
			headers: {
				connection: 'Upgrade',
				upgrade: 'websocket',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
				...headers,
			},
		});
		outgoing.once('upgrade', (_answer, socket): void => {
			socket.destroy();
			resolveAnswer({ kind: 'opened' });
		});
		outgoing.once('response', (answer): void => {
			let text = '';
			answer.setEncoding('utf8');
			answer.on('data', (chunk: string): void => {
				text += chunk;
			});
			answer.once('end', (): void => {
				let body: unknown = text;
				try {
					body = JSON.parse(text);
				} catch {
					body = text;
				}
				resolveAnswer({ kind: 'refused', status: answer.statusCode ?? 0, body });
			});
		});
		outgoing.once('error', rejectAnswer);
		outgoing.end();
	});
}

const withheld: UpgradeAnswer = {
	kind: 'refused',
	status: 503,
	body: { error: 'central-link-unavailable' },
};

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
			fleetStampDigest: createHash('sha256').update(statement).digest('hex'),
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

describe.runIf(jointSelected)(`person-link fleet-call guard, ${pairingLabel}`, () => {
	it.each(['cli', 'browser'] as const)(
		'expired stamp (%s): with the renewal unanswered the upgrade is withheld with 503 and no person link reaches central; once the re-sent renewal lands, the same upgrade goes out',
		async (kind): Promise<void> => {
			// Arrange: sign-in's record names central's stamp as expired, with nothing in doubt.
			const owned = await ownerReady();
			try {
				const credential = await credentialFor(owned, kind);
				const before = await holdStampRecord(owned, nowSeconds(owned) - 1);
				const eventsBefore = owned.joint.link.events.length;
				const linksBefore = owned.joint.link.personLinks.length;
				// Central applies the first renewal, but its reply never reaches sign-in.
				const lost = owned.joint.link.dropReplyOfNext(isProvisioningSend);
				// Act
				const first = await upgradePersonLink(owned, credential);
				await lost.dropped;
				const linksWhileWithheld = owned.joint.link.personLinks.length - linksBefore;
				const second = await upgradePersonLink(owned, credential);
				// Assert: withheld, then out; the renewal was re-sent byte for byte and applied once.
				expect(first).toEqual(withheld);
				expect(linksWhileWithheld).toBe(0);
				expect(second).toEqual({ kind: 'opened' });
				expect(owned.joint.link.personLinks.length - linksBefore).toBe(1);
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

	it('D7 renewal deadline: a renewal central never answers ends at its deadline; with nothing pending the upgrade over a valid stamp still goes out, and over an expired one it is withheld', async (): Promise<void> => {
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
			const linksBefore = owned.joint.link.personLinks.length;
			const eventsBefore = owned.joint.link.events.length;
			// Act 1: central never sees the renewal; its deadline fires once the send is held.
			const firstHold = owned.joint.link.holdNext(isProvisioningSend);
			holds.push(firstHold.release);
			await armRenewalDeadline(harness, prefix, owned.organizationId);
			const overValid = upgradePersonLink(owned, credential);
			await firstHold.entered;
			await releaseDeadlineBarrier(harness, prefix, owned.organizationId);
			const overValidStamp = await overValid;
			const linksAfterValid = owned.joint.link.personLinks.length - linksBefore;
			// Act 2: the same, over a stamp that has expired.
			await holdStampRecord(owned, nowSeconds(owned) - 1);
			const secondHold = owned.joint.link.holdNext(isProvisioningSend);
			holds.push(secondHold.release);
			await armRenewalDeadline(harness, prefix, owned.organizationId);
			const overExpired = upgradePersonLink(owned, credential);
			await secondHold.entered;
			await releaseDeadlineBarrier(harness, prefix, owned.organizationId);
			const overExpiredStamp = await overExpired;
			// Assert
			expect(overValidStamp).toEqual({ kind: 'opened' });
			expect(linksAfterValid).toBe(1);
			expect(overExpiredStamp).toEqual(withheld);
			expect(owned.joint.link.personLinks.length - linksBefore).toBe(1);
			expect(linkSince(owned, eventsBefore)).toEqual(['setup:held', 'setup:held']);
		} finally {
			await setRenewalDeadlineBarrier(harness, null);
			for (const release of holds) release();
			await owned.joint.close();
		}
	});

	it("central restarts empty (R-notdue, R-floors): a ready organization that is not due meets central's own 503 on its next upgrade; sign-in probes none, sets it up again, pushes its floors again with the organization fence first, and the retried upgrade is admitted", async (): Promise<void> => {
		// Arrange: steady state, provisioned with its floors pushed; the stamp is not due.
		const owned = await ownerReady();
		try {
			const credential = await credentialFor(owned, 'cli');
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
			const linksBefore = owned.joint.link.personLinks.length;
			const pushes = owned.joint.link.captureReplies(
				({ path }) => path === '/internal/organization-authorization-revisions',
			);
			const pushedKinds: string[] = [];
			owned.joint.link.captureReplies(({ path, body }) => {
				if (path === '/internal/organization-authorization-revisions')
					pushedKinds.push(z.looseObject({ kind: z.string() }).parse(body).kind);
				return false;
			});
			// Act: the first upgrade after the restart.
			const answered = await upgradePersonLink(owned, credential);
			// Assert: admitted by the one retry after the recovery.
			expect(answered).toEqual({ kind: 'opened' });
			expect(owned.joint.link.personLinks.length - linksBefore).toBe(2);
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
					digest: createHash('sha256')
						.update(after.statement ?? '')
						.digest('hex'),
					sent: null,
				},
			]);
		} finally {
			await owned.joint.close();
		}
	});

	it.each(['cli', 'browser'] as const)(
		"R-retrysignal (%s): after an emptied central recovers, the retried upgrade carries the run's deadline to the link and is aborted there; the first send carries none",
		async (kind): Promise<void> => {
			// Arrange: central restarts empty; the retry after the recovery is held at the link.
			const owned = await ownerReady();
			const { harness } = owned.joint;
			const prefix = `person-link-retry-${controlledSignInIds.nextId()}`;
			const retryHold = owned.joint.link.holdPersonLink({ passing: 1 });
			try {
				const credential = await credentialFor(owned, kind);
				await owned.joint.restartCentralEmpty();
				await setRetryDeadlineBarrier(harness, prefix);
				await armRenewalDeadline(harness, prefix, owned.organizationId);
				const linksBefore = owned.joint.link.personLinks.length;
				// Act: the upgrade meets the 503, recovers, and its retry is held until the deadline.
				const pending = upgradePersonLink(owned, credential);
				// An upgrade answered before any retry was sent ends the case with that answer.
				const retried = await Promise.race([
					retryHold.entered.then((): true => true),
					pending.then((): false => false),
				]);
				expect(retried ? 'the retry reached the link' : await pending).toBe(
					'the retry reached the link',
				);
				await releaseDeadlineBarrier(harness, prefix, owned.organizationId);
				const answered = await pending;
				// Assert: the caller ends at the deadline; the retry's signal was aborted at the link.
				expect(answered).toEqual(withheld);
				expect(owned.joint.link.personLinks.length - linksBefore).toBe(2);
				expect(await retrySignalObservations(harness)).toEqual({
					observations: [{ first: 'not-aborted', retry: 'aborted:TimeoutError', samePath: true }],
				});
				// Node: the hop closed the held upgrade, and the fault seam saw it go (peer close).
				// workerd shows the aborted signal only before the CENTRAL_LINK binding.
				if (jointHost === 'node') await retryHold.abandoned;
			} finally {
				await setRetryDeadlineBarrier(harness, null);
				retryHold.release();
				await owned.joint.close();
			}
		},
	);
});
