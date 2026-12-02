import { expect, it } from 'vitest';

import {
	isMachineDecisionCurrent,
	isMachineTokenCurrent,
} from '#sign-in-core/machine-login/machine-token-policy';

const now = 1_800_000_000;

it.each([
	{ decided: 5, deadline: 3605, current: true },
	{ decided: 6, deadline: 3606, current: false },
	{ decided: -60, deadline: 30, current: true },
	{ decided: -61, deadline: 30, current: false },
	{ decided: -20, deadline: 0, current: false },
	{ decided: 2, deadline: 2, current: false },
	{ decided: 0, deadline: 3601, current: false },
])(
	'checks decision offset $decided and deadline offset $deadline',
	({ decided, deadline, current }): void => {
		expect(
			isMachineDecisionCurrent({ decidedAt: now + decided, grantExpiresAt: now + deadline }, now),
		).toBe(current);
	},
);

it.each([
	{ issued: 5, expires: 3605, current: true },
	{ issued: 6, expires: 3606, current: false },
	{ issued: 0, expires: 0, current: false },
	{ issued: 2, expires: 2, current: false },
	{ issued: 0, expires: 3601, current: false },
])('checks JWT offsets $issued and $expires', ({ issued, expires, current }): void => {
	expect(isMachineTokenCurrent({ iat: now + issued, exp: now + expires }, now)).toBe(current);
});
