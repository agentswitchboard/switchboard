import { expect, it } from 'vitest';

import { webAuthorizationFactorSatisfied } from '#sign-in-core/better-auth/first-party-web-authorization';
import { epochMillisecondsSchema } from '#sign-in-core/contracts/sign-in-platform';

const min_auth_time = 2_208_988_800;
it.each([
	[-1000, 0, false],
	[0, 0, true],
	[0, 60000, true],
	[0, 61000, false],
	[1, 0, false],
] as const)('checks passkey offset %i ms at elapsed %i ms', (offset, elapsed, accepted) => {
	expect(
		webAuthorizationFactorSatisfied({
			query: { min_auth_time, acr_values: 'urn:switchboard:2fa:passkey', max_age: 60 },
			now: min_auth_time * 1000 + elapsed,
			confirmation: {
				kind: 'confirmed',
				method: 'passkey',
				at: epochMillisecondsSchema.parse(min_auth_time * 1000 + offset),
			},
		}),
	).toBe(accepted);
});
it('requires confirmation even when only a lower bound is supplied', () => {
	expect(
		webAuthorizationFactorSatisfied({
			query: { min_auth_time },
			now: min_auth_time * 1000,
			confirmation: { kind: 'unconfirmed' },
		}),
	).toBe(false);
});
