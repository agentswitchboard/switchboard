import { expect, it } from 'vitest';

import { createStorageTestHost } from '#sign-in-test-support/storage-cases/dual-storage-test-host';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';

useControlledSignInClock();
it.each(['better-sqlite3', 'd1-workerd'] as const)(
	'redeems exactly once when three CLI polls have all read the approved code on %s',
	async (leg) => {
		const host = await createStorageTestHost(leg);
		try {
			const observation = await host.runCommand({ kind: 'person-cli-device-redemption-race' });
			expect(observation).toEqual({
				readArrivals: 3,
				statuses: [200, 400, 400],
				validPairs: 1,
				invalidGrants: 2,
				finalStatus: 'redeemed',
				logins: 1,
				refreshTokens: 1,
				loginNamedByCode: true,
			});
		} finally {
			await host.close();
		}
	},
);

it.each(['better-sqlite3', 'd1-workerd'] as const)(
	'answers a failed login write as retryable and keeps the approved code redeemable on %s',
	async (leg) => {
		const host = await createStorageTestHost(leg);
		try {
			expect(await host.runCommand({ kind: 'person-cli-device-redemption-outage' })).toEqual({
				failed: { status: 503, retryAfter: '5', body: { error: 'temporarily_unavailable' } },
				afterFailure: { codeStatus: 'approved', logins: 0, refreshTokens: 0 },
				retriedStatus: 200,
				afterRetry: { codeStatus: 'redeemed', logins: 1, refreshTokens: 1 },
			});
		} finally {
			await host.close();
		}
	},
);
