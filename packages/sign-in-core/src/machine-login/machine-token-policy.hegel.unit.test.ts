import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import {
	isMachineDecisionCurrent,
	isMachineTokenCurrent,
} from '#sign-in-core/machine-login/machine-token-policy';

const settings: Partial<hegel.Settings> = {
	testCases: 200,
	derandomize: true,
	database: hegel.Database.disabled,
};
const timestamps = generators.integers({ minValue: 1_799_000_000, maxValue: 1_801_000_000 });
const lifetimeBoundaries = [0, 1, 3600, 3601];
const lifetimes = generators.integers({ minValue: -10, maxValue: 3700 });

function requireDecisionVerdict(now: number, offset: number, lifetime: number): void {
	const decidedAt = now + offset;
	const grantExpiresAt = decidedAt + lifetime;
	const expected =
		decidedAt <= now + 5 &&
		now <= decidedAt + 60 &&
		grantExpiresAt > now &&
		grantExpiresAt > decidedAt &&
		grantExpiresAt <= decidedAt + 3600;
	expect(isMachineDecisionCurrent({ decidedAt, grantExpiresAt }, now)).toBe(expected);
}

function requireTokenVerdict(now: number, offset: number, lifetime: number): void {
	const iat = now + offset;
	const exp = iat + lifetime;
	const expected = iat <= now + 5 && exp > now && exp > iat && exp - iat <= 3600;
	expect(isMachineTokenCurrent({ iat, exp }, now)).toBe(expected);
}

it('matches the machine decision time window across generated timestamps and exact boundaries', (): void => {
	hegel.test((testCase) => {
		const now = testCase.draw(timestamps);
		const offset = testCase.draw(generators.integers({ minValue: -120, maxValue: 30 }));
		const lifetime = testCase.draw(lifetimes);
		requireDecisionVerdict(now, offset, lifetime);
		for (const boundaryOffset of [-61, -60, -1, 0, 5, 6]) {
			for (const boundaryLifetime of lifetimeBoundaries)
				requireDecisionVerdict(now, boundaryOffset, boundaryLifetime);
		}
	}, settings);
});

it('matches the machine JWT time window across generated timestamps and exact boundaries', (): void => {
	hegel.test((testCase) => {
		const now = testCase.draw(timestamps);
		const offset = testCase.draw(generators.integers({ minValue: -60, maxValue: 30 }));
		const lifetime = testCase.draw(lifetimes);
		requireTokenVerdict(now, offset, lifetime);
		for (const boundaryOffset of [-61, -60, -1, 0, 5, 6]) {
			for (const boundaryLifetime of lifetimeBoundaries)
				requireTokenVerdict(now, boundaryOffset, boundaryLifetime);
		}
	}, settings);
});
