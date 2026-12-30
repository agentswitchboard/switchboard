import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';

import {
	decideRefreshChainTransition,
	type RefreshChainDecision,
	type RefreshChainTokenState,
} from '#sign-in-core/refresh-chains/refresh-chain-machine';

const nowMs = 1_800_000_000_000;
const chainId = '019a3dce-2000-7000-8000-000000000001';

describe('one presented refresh token', () => {
	it.each<{
		readonly name: string;
		readonly state: RefreshChainTokenState;
		readonly decision: RefreshChainDecision;
	}>([
		{
			name: 'refuses an unknown token',
			state: { kind: 'missing' },
			decision: { kind: 'refuse-invalid-grant' },
		},
		{
			name: 'rotates an unused token one millisecond before it expires',
			state: { kind: 'active', expiresAtMs: nowMs + 1, keyMatches: true, chainId },
			decision: { kind: 'rotate-active', chainId },
		},
		{
			name: 'rotates an unused token that no login owns yet',
			state: { kind: 'active', expiresAtMs: nowMs + 1, keyMatches: true, chainId: null },
			decision: { kind: 'rotate-active', chainId: null },
		},
		{
			name: 'refuses an unused token exactly at its expiry, keeping its chain',
			state: { kind: 'active', expiresAtMs: nowMs, keyMatches: true, chainId },
			decision: { kind: 'refuse-invalid-grant' },
		},
		{
			name: 'refuses another key on an unused token without consuming it',
			state: { kind: 'active', expiresAtMs: nowMs + 1, keyMatches: false, chainId },
			decision: { kind: 'refuse-dpop-proof' },
		},
		{
			name: 'returns the successor that was never used',
			state: {
				kind: 'rotated-pending-successor',
				keyMatches: true,
				chainId,
				successorExpiresAtMs: nowMs + 1,
			},
			decision: { kind: 'replay-successor-and-slide', chainId },
		},
		{
			name: 'ends the chain when another key presents a rotated token',
			state: {
				kind: 'rotated-pending-successor',
				keyMatches: false,
				chainId,
				successorExpiresAtMs: nowMs + 1,
			},
			decision: { kind: 'revoke-single-chain-and-refuse', chainId },
		},
		{
			name: 'ends the chain when the unused successor has just expired',
			state: {
				kind: 'rotated-pending-successor',
				keyMatches: true,
				chainId,
				successorExpiresAtMs: nowMs,
			},
			decision: { kind: 'revoke-single-chain-and-refuse', chainId },
		},
		{
			name: 'ends the chain when the successor was already used',
			state: { kind: 'rotated-late-reuse', chainId },
			decision: { kind: 'revoke-single-chain-and-refuse', chainId },
		},
		{
			name: 'refuses a token whose chain is already over',
			state: { kind: 'revoked', chainId },
			decision: { kind: 'refuse-invalid-grant' },
		},
	])('$name', ({ state, decision }) => {
		expect(decideRefreshChainTransition({ state, nowMs })).toEqual(decision);
	});
});

/** The contract's own record of one login: which generation is unused, and whether it ended. */
interface ReferenceLogin {
	/** The generation its client may still refresh with. */
	unusedGeneration: number;
	unusedExpiresAtMs: number;
	ended: boolean;
}
interface Holding {
	readonly generation: number;
	readonly keyMatches: boolean;
}

const lifetimeMs = 30 * 24 * 60 * 60 * 1000;
const holdingName = (login: ReferenceLogin, { generation }: Holding): string => {
	const age = login.unusedGeneration - generation;
	return age === 0 ? 'unused' : age === 1 ? 'predecessor' : 'older';
};

/** What a store holding this login would report about the presented generation. */
function storedState(login: ReferenceLogin, holding: Holding): RefreshChainTokenState {
	if (login.ended) return { kind: 'missing' };
	switch (holdingName(login, holding)) {
		case 'unused':
			return {
				kind: 'active',
				expiresAtMs: login.unusedExpiresAtMs,
				keyMatches: holding.keyMatches,
				chainId,
			};
		case 'predecessor':
			return {
				kind: 'rotated-pending-successor',
				keyMatches: holding.keyMatches,
				chainId,
				successorExpiresAtMs: login.unusedExpiresAtMs,
			};
		default:
			return { kind: 'rotated-late-reuse', chainId };
	}
}

it('keeps one login alive through lost responses and ends it only for a real second holder', () => {
	const reached = new Map<string, number>();
	hegel.test(
		(trial) => {
			let now = nowMs;
			const login: ReferenceLogin = {
				unusedGeneration: 0,
				unusedExpiresAtMs: now + lifetimeMs,
				ended: false,
			};
			const steps = trial.draw(generators.integers({ minValue: 1, maxValue: 12 }));
			for (let step = 0; step < steps; step += 1) {
				now += trial.draw(
					generators.sampledFrom([0, 1, 300_000, 300_001, lifetimeMs - 1, lifetimeMs] as const),
				);
				const holding: Holding = {
					generation: Math.max(
						0,
						login.unusedGeneration -
							trial.draw(generators.sampledFrom([0, 0, 0, 1, 1, 2] as const)),
					),
					keyMatches: trial.draw(generators.sampledFrom([true, true, true, true, false] as const)),
				};
				const name = holdingName(login, holding);
				const live = !login.ended && now < login.unusedExpiresAtMs;
				const { kind } = decideRefreshChainTransition({
					state: storedState(login, holding),
					nowMs: now,
				});

				// The rule as the contract words it, over the login's history and not over the state.
				let expected: RefreshChainDecision['kind'];
				if (login.ended || (name === 'unused' && !live)) expected = 'refuse-invalid-grant';
				else if (name === 'unused')
					expected = holding.keyMatches ? 'rotate-active' : 'refuse-dpop-proof';
				else if (name === 'predecessor' && live && holding.keyMatches)
					expected = 'replay-successor-and-slide';
				else expected = 'revoke-single-chain-and-refuse';
				expect(kind).toBe(expected);

				const label = `${login.ended ? 'ended' : name}${live || login.ended ? '' : ':expired'}${holding.keyMatches ? '' : ':other-key'}`;
				reached.set(label, (reached.get(label) ?? 0) + 1);
				if (kind === 'rotate-active') login.unusedGeneration += 1;
				if (kind === 'rotate-active' || kind === 'replay-successor-and-slide')
					login.unusedExpiresAtMs = Math.max(login.unusedExpiresAtMs, now + lifetimeMs);
				if (kind === 'revoke-single-chain-and-refuse') login.ended = true;
			}
		},
		{ testCases: 500, derandomize: true, database: hegel.Database.disabled },
	);
	for (const label of [
		'unused',
		'unused:other-key',
		'unused:expired',
		'predecessor',
		'predecessor:other-key',
		'predecessor:expired',
		'older',
		'ended',
	])
		expect(reached.get(label) ?? 0, label).toBeGreaterThan(10);
});
