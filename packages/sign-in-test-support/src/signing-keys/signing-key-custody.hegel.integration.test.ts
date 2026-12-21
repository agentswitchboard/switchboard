import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { it, expect } from 'vitest';

import { startCustodyHost } from '#sign-in-test-support/signing-keys/custody-host';

it.each(['node', 'workerd'] as const)(
	'runs 60 generated rotation and interrupted restore histories on %s',
	async (leg) => {
		const host = await startCustodyHost(leg);
		const reached = new Set<string>();
		try {
			await hegel.testAsync(
				async (trial) => {
					const recovery = trial.draw(generators.sampledFrom([true, false]));
					if (recovery) {
						const epoch = trial.draw(generators.integers({ minValue: 0, maxValue: 1000000 }));
						expect(await host.run({ kind: 'recovery', epoch })).toBe('recovered');
						reached.add('fence-resume-complete');
						return;
					}
					const track = trial.draw(generators.sampledFrom(['other', 'statement'] as const));
					const emergency = trial.draw(generators.sampledFrom([true, false]));
					const rounds = trial.draw(generators.integers({ minValue: 1, maxValue: 5 }));
					const lifetime = trial.draw(generators.integers({ minValue: 1, maxValue: 300 }));
					const emergencies = emergency ? rounds : 0;
					expect(await host.run({ kind: 'rotation', track, lifetime, emergency, rounds })).toEqual({
						track,
						emergencies,
						generation: 4 + 3 * emergencies,
					});
					reached.add(track);
					reached.add(emergency ? 'revoke-with-grace' : 'ordinary');
				},
				{ testCases: 60, derandomize: true, database: hegel.Database.disabled },
			);
			expect([...reached].toSorted()).toEqual([
				'fence-resume-complete',
				'ordinary',
				'other',
				'revoke-with-grace',
				'statement',
			]);
		} finally {
			await host.close();
		}
	},
);
