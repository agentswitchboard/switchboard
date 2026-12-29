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
			});
		} finally {
			await host.close();
		}
	},
);
