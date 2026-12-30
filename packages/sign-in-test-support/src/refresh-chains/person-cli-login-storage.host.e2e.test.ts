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
				machineRepliesWithSeededSuccessor: true,
			});
		} finally {
			await host.close();
		}
	},
);
