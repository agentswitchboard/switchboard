import { expect, it } from 'vitest';

import {
	refusedCliAnswer,
	retryableCliAnswer,
} from '#sign-in-test-support/refresh-chains/person-cli-client';
import { cliUpgradeSeedSchema } from '#sign-in-test-support/refresh-chains/person-cli-upgrade-seed';
import { createStorageTestHost } from '#sign-in-test-support/storage-cases/dual-storage-test-host';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';

useControlledSignInClock();

it.each(['better-sqlite3', 'd1-workerd'] as const)(
	'keeps one committed outcome when refreshes race or their release fails on %s',
	async (leg) => {
		const host = await createStorageTestHost(leg);
		try {
			// C1: the successor's real use wins, and the late slide leaves both expiries alone.
			expect(
				await host.runCommand({
					kind: 'person-cli-login',
					scenario: 'successor-used-before-slide',
				}),
			).toEqual({
				steps: ['slide', 'revocation'],
				useStatus: 200,
				slideWroteNothing: true,
				tokensBeforeRevocation: 3,
				replay: refusedCliAnswer('invalid_grant'),
				tokensAfter: 0,
				loginEnded: [true],
			});
			for (const scenario of ['rotation-race', 'legacy-adoption-race'] as const)
				expect(await host.runCommand({ kind: 'person-cli-login', scenario }), scenario).toEqual({
					logins: 1,
					tokens: 2,
					sameSuccessor: true,
					namesStoredLogin: [true, true],
					organizationKept: [true, true],
				});
			// F6 and R5: the rotation committed, so whatever withheld its answer, a retry that is
			// allowed again returns that same successor.
			const signedOut = refusedCliAnswer('invalid_grant');
			for (const [scenario, withheld, authorityReads] of [
				['release-store-unavailable', retryableCliAnswer, 1],
				['release-deadline-before-read', retryableCliAnswer, 0],
				['release-deadline-after-read', retryableCliAnswer, 1],
				['release-policy-changed', retryableCliAnswer, 1],
				['release-role-unknown', retryableCliAnswer, 1],
				['release-person-unverified', signedOut, 1],
				['release-member-removed', signedOut, 1],
				['release-person-deactivated', signedOut, 1],
				['release-organization-stopped', signedOut, 1],
				['release-organization-deleted', signedOut, 1],
			] as const)
				expect
					.soft(await host.runCommand({ kind: 'person-cli-login', scenario }), scenario)
					.toEqual({
						withheld,
						authorityReads,
						tokensCommitted: 2,
						replayRecordSealed: true,
						retriedSameLogin: true,
						retriedCommittedSuccessor: true,
						tokensAfterRetry: 2,
					});
		} finally {
			await host.close();
		}
	},
);

it.each(['better-sqlite3', 'd1-workerd'] as const)(
	'C5 keeps every login the last release stored when a filled store is upgraded on %s',
	async (leg) => {
		const host = await createStorageTestHost(leg, 'before-cli-logins');
		try {
			const seed = cliUpgradeSeedSchema.parse(
				await host.runCommand({ kind: 'seed-cli-logins-0008' }),
			);
			await host.upgrade();
			const continued = { organizationKept: true, loginOwnsToken: true, slidDays: 30 };
			expect(await host.runCommand({ kind: 'exercise-upgraded-cli-logins', seed })).toEqual({
				adoptions: [
					{ kind: 'available', value: { loginsAdopted: 4 } },
					{ kind: 'available', value: { loginsAdopted: 0 } },
				],
				adopted: {
					soleOrganization: true,
					firstMac: true,
					secondMac: true,
					loopbackSeveralOrganizations: null,
					conflictingDeviceOrganizations: null,
					signedOut: null,
					expiredSession: null,
					explicitlyRevoked: true,
				},
				rowsDeleted: 0,
				browserAnswers: [200, 303, 303],
				browserSessionsLeft: 0,
				inFlight: {
					soleOrganization: { cli: 'minted', tuiGateway: 'minted' },
					firstMac: { cli: 'minted', tuiGateway: 'minted' },
					secondMac: { cli: 'minted', tuiGateway: 'minted' },
					beforeRevocation: { cli: 'minted', tuiGateway: 'minted' },
					revocation: 200,
					afterRevocation: { cli: '401 session-required', tuiGateway: '401 session-required' },
					afterRevocationSessionsLeft: 1,
				},
				// Its browser session was still live, so its refresh names the organization and adopts it.
				loopbackSeveralOrganizations: {
					...continued,
					loginOwnsToken: false,
					confirmationKept: false,
				},
				afterBrowserSessionsEnded: {
					soleOrganization: { ...continued, confirmationKept: true },
					firstMac: { ...continued, confirmationKept: true },
					secondMac: { ...continued, confirmationKept: true },
					conflictingDeviceOrganizations: refusedCliAnswer('invalid_grant'),
					signedOut: refusedCliAnswer('invalid_grant'),
					expiredSession: refusedCliAnswer('invalid_grant'),
				},
				loginsForEndedSessions: 0,
				// The last release's record still opens; the next rotation seals its own the new way.
				machine: {
					releasedRecordOpened: true,
					newRecordsSealed: [true],
					newRecordOpened: true,
				},
			});
		} finally {
			await host.close();
		}
	},
);

const adopts = (loginsAdopted: number): unknown => ({
	kind: 'available',
	value: { loginsAdopted },
});

it.each(['better-sqlite3', 'd1-workerd'] as const)(
	'C5 keeps an older login whose adoption failed once before its browser signed out on %s',
	async (leg) => {
		const host = await createStorageTestHost(leg, 'before-cli-logins');
		try {
			const seed = cliUpgradeSeedSchema.parse(
				await host.runCommand({ kind: 'seed-cli-logins-0008' }),
			);
			await host.upgrade();

			expect(await host.runCommand({ kind: 'exercise-failed-cutover', seed })).toEqual({
				failed: { kind: 'store-unavailable', reason: 'database-error' },
				loginsAfterFailure: 0,
				refusedSignOut: 503,
				afterRefusal: {
					sessions: 1,
					token: { namesItsSession: 1, chainId: null, legacyAdoptionState: 'pending' },
				},
				recovered: adopts(4),
				signOut: 303,
				sessionsAfterSignOut: 0,
				refreshed: { organizationKept: true, loginOwnsToken: true },
				alreadyEnded: [refusedCliAnswer('invalid_grant'), refusedCliAnswer('invalid_grant')],
			});
		} finally {
			await host.close();
		}
	},
);

it.each(['better-sqlite3', 'd1-workerd'] as const)(
	'C5 never decides again about a login the cutover skipped, whatever memberships change, on %s',
	async (leg) => {
		const host = await createStorageTestHost(leg, 'before-cli-logins');
		try {
			const seed = cliUpgradeSeedSchema.parse(
				await host.runCommand({ kind: 'seed-cli-logins-0008' }),
			);
			await host.upgrade();
			const skipped = { namesItsSession: 1, chainId: null, legacyAdoptionState: 'deferred' };

			expect(await host.runCommand({ kind: 'exercise-repeated-cutover', seed })).toEqual({
				first: adopts(4),
				skipped: [skipped, skipped],
				repeated: adopts(0),
				stillSkipped: [skipped, skipped],
				withoutSelection: {
					...refusedCliAnswer('invalid_grant'),
					body: { error: 'invalid_grant', message: 'no-organization' },
				},
				afterRefusal: skipped,
				withSelection: {
					selectedOrganization: true,
					storedOrganization: true,
					token: { namesItsSession: 1, chainId: expect.any(String), legacyAdoptionState: null },
				},
			});
		} finally {
			await host.close();
		}
	},
);

it.each(
	(['better-sqlite3', 'd1-workerd'] as const).flatMap((leg) =>
		(['before-adoption', 'after-adoption'] as const).map((overlap) => [overlap, leg] as const),
	),
)(
	'C5 keeps a login the last release rotated during a rolling deploy, %s, on %s',
	async (overlap, leg) => {
		const host = await createStorageTestHost(leg, 'before-cli-logins');
		try {
			const seed = cliUpgradeSeedSchema.parse(
				await host.runCommand({ kind: 'seed-cli-logins-0008' }),
			);
			await host.upgrade();
			const adoptedFirst = overlap === 'after-adoption';
			const waiting = { chain: null, state: 'pending' };

			expect(await host.runCommand({ kind: 'exercise-rolling-deploy', seed, overlap })).toEqual({
				firstAdoption: adoptedFirst ? adopts(4) : null,
				written: {
					used: adoptedFirst ? { chain: 'used', state: null } : waiting,
					successor: waiting,
					machine: waiting,
				},
				// Afterwards only the sign-out itself can adopt it, before it deletes the session.
				adoption: adoptedFirst ? null : adopts(4),
				signOut: 303,
				sessionsLeft: 0,
				afterSignOut: {
					used: { chain: adoptedFirst ? 'used' : null, state: null },
					successor: { chain: 'successor', state: null },
					machine: { chain: 'enrollment', state: null },
				},
				refreshed: { organizationKept: true, loginOwnsToken: true },
				minted: 'minted',
			});
		} finally {
			await host.close();
		}
	},
);

const waitingToken = { namesItsSession: 1, chainId: null, legacyAdoptionState: 'pending' };
const asApproved = { signed: 'approved', stored: 'approved' };

it.each(
	(['better-sqlite3', 'd1-workerd'] as const).flatMap((leg) =>
		(
			[
				['undisturbed', null],
				['adoption-fails-once', { answer: retryableCliAnswer, token: waitingToken, logins: 4 }],
				['used-meanwhile', { sameSuccessor: true, ...asApproved }],
			] as const
		).map(([circumstance, interference]) => ({ circumstance, interference, leg })),
	),
)(
	'C5 keeps a late login on its approved organization after its browser switched, $circumstance, on $leg',
	async ({ circumstance, interference, leg }) => {
		const host = await createStorageTestHost(leg, 'before-cli-logins');
		try {
			const seed = cliUpgradeSeedSchema.parse(
				await host.runCommand({ kind: 'seed-cli-logins-0008' }),
			);
			await host.upgrade();

			expect(
				await host.runCommand({ kind: 'exercise-late-successor-refresh', seed, circumstance }),
			).toEqual({
				firstAdoption: adopts(4),
				switched: 200,
				written: waitingToken,
				interference,
				refreshed: asApproved,
				loginOwnsToken: true,
				afterwards: { ...waitingToken, chainId: expect.any(String), legacyAdoptionState: null },
				minted: 'minted',
				loginsForSwitchedOrganization: 0,
			});
		} finally {
			await host.close();
		}
	},
);

it.each(['better-sqlite3', 'd1-workerd'] as const)(
	'C5 lets a late login of no certain organization take the browser choice once deferred on %s',
	async (leg) => {
		const host = await createStorageTestHost(leg, 'before-cli-logins');
		try {
			const seed = cliUpgradeSeedSchema.parse(
				await host.runCommand({ kind: 'seed-cli-logins-0008' }),
			);
			await host.upgrade();

			expect(await host.runCommand({ kind: 'exercise-late-ambiguous-successor', seed })).toEqual({
				written: waitingToken,
				whileWaiting: retryableCliAnswer,
				afterRefusal: waitingToken,
				refreshed: { signed: 'switched to', stored: 'switched to' },
			});
		} finally {
			await host.close();
		}
	},
);

it.each(['better-sqlite3', 'd1-workerd'] as const)(
	'C2 leaves a loopback sign-in in progress alone when another start adopts older logins on %s',
	async (leg) => {
		const host = await createStorageTestHost(leg);
		try {
			const unbound = [{ chainId: null, legacyAdoptionState: null }];
			expect(
				await host.runCommand({ kind: 'interrupt-loopback-exchange', interruption: 'adoption' }),
			).toEqual({
				held: { stored: unbound, adoption: adopts(0), afterwards: unbound },
				loginNamed: [true],
				signOut: 303,
				sessionsLeft: 0,
				sameLogin: true,
				minted: 'minted',
			});
			// The new token never holds up a sign-out, which then leaves the exchange no login.
			expect(
				await host.runCommand({
					kind: 'interrupt-loopback-exchange',
					interruption: 'browser-session-ended',
				}),
			).toEqual({
				held: { stored: unbound, signOut: 303, sessionsLeft: 0, afterwards: unbound },
				answer: refusedCliAnswer('invalid_grant'),
				logins: 0,
			});
		} finally {
			await host.close();
		}
	},
);
