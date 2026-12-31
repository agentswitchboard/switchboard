import { createPersonProofKey, member } from '@agent-collaboration/sign-in-core';
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, it } from 'vitest';

import {
	boundShrinking,
	fuzzCasesOverride,
	fuzzSeed,
	fuzzSettings,
} from '#sign-in-test-support/fuzz/fuzz-settings';
import { createReachTracker } from '#sign-in-test-support/fuzz/reach-assertions';
import {
	dayMs,
	hourMs,
	startPersonCliHost,
	type PersonCliHost,
} from '#sign-in-test-support/refresh-chains/person-cli-host';
import {
	advance,
	changeBrowser,
	authorityLosses,
	cliLoginOutcomes,
	ensureWorkingLogin,
	healthy,
	loseReply,
	macNames,
	mintBothTickets,
	present,
	refreshConcurrently,
	replayPastPredecessorExpiry,
	requireStoredLogins,
	revoke,
	refreshWithout,
	rotate,
	setAuthority,
	startCliLoginSequence,
	unknownToken,
	useLiveLogins,
	type CliLoginCoverage,
	type CliLoginSequence,
	type MacName,
} from '#sign-in-test-support/refresh-chains/person-cli-login-sequence';
import {
	cliAccessTokenLifetimeMs,
	cliLoginLifetimeMs,
	currentCliToken,
	fullAuthority,
} from '#sign-in-test-support/refresh-chains/person-cli-refresh-state-model';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';

useControlledSignInClock();

let host: PersonCliHost;
let shared: Pick<CliLoginSequence, 'host' | 'membership' | 'foreignKey'>;

beforeAll(async () => {
	host = await startPersonCliHost();
	const { harness, io } = host.fixture;
	const [membership] = await harness.database
		.select()
		.from(member)
		.where(eq(member.organizationId, host.organizationId));
	if (membership === undefined) throw new Error('The owner has no membership');
	shared = { host, membership, foreignKey: await createPersonProofKey(io.crypto) };
});
afterAll(async () => {
	await host?.close();
});

const anyMac = generators.sampledFrom(macNames);

async function workingMac(testCase: hegel.TestCase, state: CliLoginSequence): Promise<MacName> {
	const name = testCase.draw(anyMac);
	await ensureWorkingLogin(state, name);
	return name;
}

const machine: hegel.stateful.StateMachine<CliLoginSequence> = {
	rules: {
		rotate: async (testCase, state): Promise<void> => {
			await rotate(state, await workingMac(testCase, state));
		},
		'lost-reply': async (testCase, state): Promise<void> => {
			const name = await workingMac(testCase, state);
			const token = await loseReply(state, name);
			await advance(
				state,
				testCase.draw(
					generators.sampledFrom([0, 30_000, 301_000, hourMs, 12 * hourMs, 8 * dayMs, 29 * dayMs]),
				),
			);
			await present(state, name, { ...healthy, token });
		},
		'replay-past-predecessor-expiry': async (testCase, state): Promise<void> => {
			await replayPastPredecessorExpiry(state, await workingMac(testCase, state));
		},
		'present-past-successor-expiry': async (testCase, state): Promise<void> => {
			const name = await workingMac(testCase, state);
			const lost = await loseReply(state, name);
			await advance(
				state,
				cliLoginLifetimeMs + testCase.draw(generators.sampledFrom([0, 1, dayMs])),
			);
			// The current token is only refused; the used one then ends the login.
			for (const token of [currentCliToken(state.macs[name].login), lost])
				await present(state, name, { ...healthy, token });
		},
		'late-replay': async (testCase, state): Promise<void> => {
			const name = await workingMac(testCase, state);
			const token = await loseReply(state, name);
			await rotate(state, name);
			// A reuse that could not be stored is only retryable, and still ends the login afterwards.
			if (testCase.draw(generators.booleans()))
				await present(state, name, { ...healthy, token, fault: 'login-not-writable' });
			await present(state, name, { ...healthy, token });
			await mintBothTickets(state, name);
		},
		'concurrent-rotate': async (testCase, state): Promise<void> => {
			const name = await workingMac(testCase, state);
			await refreshConcurrently(state, name, testCase.draw(generators.sampledFrom([2, 3])));
		},
		'wrong-key': async (testCase, state): Promise<void> => {
			const name = await workingMac(testCase, state);
			const lost = await loseReply(state, name);
			const presentsLost = testCase.draw(generators.booleans());
			await present(state, name, {
				token: presentsLost ? lost : currentCliToken(state.macs[name].login),
				holdsLoginKey: false,
				fault: 'none',
			});
		},
		'service-fault': async (testCase, state): Promise<void> => {
			const name = await workingMac(testCase, state);
			const lost = await loseReply(state, name);
			for (const fault of ['login-not-writable', 'cannot-sign'] as const)
				for (const token of [currentCliToken(state.macs[name].login), lost])
					await present(state, name, { ...healthy, token, fault });
		},
		'lose-authority': async (testCase, state): Promise<void> => {
			const name = await workingMac(testCase, state);
			const lost = await loseReply(state, name);
			// Every loss each time, from a drawn one on; the last stays lost for the steps that follow.
			const first = testCase.draw(generators.integers({ minValue: 0, maxValue: 4 }));
			for (const authority of [...authorityLosses.slice(first), ...authorityLosses.slice(0, first)])
				await refreshWithout(state, name, lost, authority);
			await mintBothTickets(state, name);
		},
		'restore-authority': async (_testCase, state): Promise<void> => {
			await setAuthority(state, fullAuthority);
		},
		// Whatever state the sequence left: an ended login, no authority, or a token used long ago.
		'present-any-token': async (testCase, state): Promise<void> => {
			const name = testCase.draw(anyMac);
			const { tokens } = state.macs[name].login;
			await present(state, name, {
				token: testCase.draw(generators.sampledFrom(tokens)),
				holdsLoginKey: testCase.draw(generators.sampledFrom([true, true, false])),
				fault: testCase.draw(
					generators.sampledFrom(['none', 'none', 'login-not-writable', 'cannot-sign'] as const),
				),
			});
		},
		'revoke-one-login': async (testCase, state): Promise<void> => {
			const name = await workingMac(testCase, state);
			// A fresh access token, so only the revocation can be why its tickets are refused.
			await rotate(state, name);
			const { tokens } = state.macs[name].login;
			const token = testCase.draw(generators.sampledFrom(tokens));
			await revoke(state, name, token, true);
			await revoke(state, name, token, false);
			await mintBothTickets(state, name);
		},
		'unknown-token': async (testCase, state): Promise<void> => {
			const name = testCase.draw(anyMac);
			await present(state, name, { ...healthy, token: unknownToken });
			await revoke(state, name, unknownToken, false);
		},
		'browser-sign-out': async (testCase, state): Promise<void> => {
			await workingMac(testCase, state);
			if (state.browser === 'signed-in') await changeBrowser(state, 'sign-out');
			await useLiveLogins(state);
		},
		'browser-organization-switch': async (testCase, state): Promise<void> => {
			await workingMac(testCase, state);
			await state.host.renewBrowser();
			state.browser = 'signed-in';
			await changeBrowser(
				state,
				testCase.draw(generators.sampledFrom(['other-organization', 'no-organization'] as const)),
			);
			await useLiveLogins(state);
		},
		'mint-ticket': async (testCase, state): Promise<void> => {
			const name = await workingMac(testCase, state);
			await rotate(state, name);
			const lifetime = cliAccessTokenLifetimeMs;
			await advance(state, testCase.draw(generators.sampledFrom([0, lifetime - 1000, lifetime])));
			await mintBothTickets(state, name);
		},
		'mint-from-any-state': async (testCase, state): Promise<void> => {
			await mintBothTickets(state, testCase.draw(anyMac));
		},
		'advance-hours': async (testCase, state): Promise<void> => {
			await advance(state, testCase.draw(generators.sampledFrom([1, 5, 12, 48])) * hourMs);
		},
	},
	invariants: {
		'each-login-matches-its-model': {
			alwaysCheck: true,
			check: async (_testCase, state): Promise<void> => requireStoredLogins(state),
		},
	},
};

/** Each outcome once, by hand. They never count toward what the generated sequences reached. */
async function exercisePinnedOutcomes(coverage: CliLoginCoverage): Promise<void> {
	const steps = async (
		label: string,
		exercise: (state: CliLoginSequence) => Promise<void>,
	): Promise<void> => {
		try {
			const state = await startCliLoginSequence({ ...shared, coverage });
			await exercise(state);
			await requireStoredLogins(state);
			await setAuthority(state, fullAuthority);
		} catch (error) {
			if (error instanceof Error) error.message = `${label}: ${error.message}`;
			throw error;
		}
	};
	await steps('lost replies', async (state) => {
		for (const delay of [30_000, 12 * hourMs]) {
			const token = await loseReply(state, 'laptop');
			await advance(state, delay);
			await present(state, 'laptop', { ...healthy, token });
		}
		await refreshConcurrently(state, 'laptop', 3);
		await replayPastPredecessorExpiry(state, 'laptop');
	});
	await steps('browser changes, then one login ends', async (state) => {
		await mintBothTickets(state, 'desktop');
		await changeBrowser(state, 'other-organization');
		await useLiveLogins(state);
		await changeBrowser(state, 'sign-out');
		await useLiveLogins(state);
		const used = await loseReply(state, 'laptop');
		await rotate(state, 'laptop');
		await present(state, 'laptop', { ...healthy, token: used, fault: 'login-not-writable' });
		await present(state, 'laptop', { ...healthy, token: used });
		await mintBothTickets(state, 'laptop');
		await rotate(state, 'desktop');
	});
	await steps('wrong keys and faults', async (state) => {
		const foreign = { holdsLoginKey: false, fault: 'none' } as const;
		const token = await loseReply(state, 'laptop');
		await present(state, 'laptop', {
			...foreign,
			token: currentCliToken(state.macs.laptop.login),
		});
		for (const fault of ['login-not-writable', 'cannot-sign'] as const)
			for (const faulted of [token, currentCliToken(state.macs.laptop.login)])
				await present(state, 'laptop', { ...healthy, token: faulted, fault });
		await present(state, 'laptop', { ...healthy, token: unknownToken });
		await present(state, 'laptop', { ...foreign, token });
		await revoke(state, 'desktop', currentCliToken(state.macs.desktop.login), true);
		await revoke(state, 'desktop', currentCliToken(state.macs.desktop.login), false);
	});
	await steps('lost authority and idle logins', async (state) => {
		const token = await loseReply(state, 'laptop');
		for (const authority of authorityLosses) {
			await refreshWithout(state, 'laptop', token, authority);
			await mintBothTickets(state, 'laptop');
		}
		await setAuthority(state, fullAuthority);
		await advance(state, cliAccessTokenLifetimeMs);
		await mintBothTickets(state, 'laptop');
		await advance(state, cliLoginLifetimeMs - cliAccessTokenLifetimeMs);
		await present(state, 'desktop', {
			...healthy,
			token: currentCliToken(state.macs.desktop.login),
		});
		await present(state, 'laptop', { ...healthy, token });
	});
}

it('C11 reaches every person CLI refresh outcome once by hand', async () => {
	const coverage = createReachTracker(cliLoginOutcomes);
	await exercisePinnedOutcomes(coverage);
	coverage.assertAllReached('Pinned person CLI refresh outcomes');
});

it('C11 answers generated sequences on two Macs as the specification says', async () => {
	const defaultCases = 40;
	const stepCount = 12;
	const generatedCases = fuzzCasesOverride ?? defaultCases;
	const coverage = createReachTracker(cliLoginOutcomes);
	await hegel.testAsync(
		boundShrinking(async (testCase): Promise<void> => {
			const state = await startCliLoginSequence({ ...shared, coverage });
			try {
				await hegel.stateful.runAsync(testCase, machine, state, { stepCount });
			} finally {
				await setAuthority(state, fullAuthority);
			}
		}),
		fuzzSettings(defaultCases),
	);
	process.stdout.write(
		`Person CLI refresh reach: ${JSON.stringify({
			seed: fuzzSeed,
			generatedCases,
			defaultCases,
			stepCount,
			generated: Object.fromEntries(coverage.counts()),
		})}\n`,
	);
	if (generatedCases < defaultCases) {
		// A reduced diagnostic run cannot stand in for the campaign, so it records that it did not.
		process.stdout.write(
			JSON.stringify({
				event: 'F1-reduced-run',
				suite: 'person-cli-refresh-resilience',
				budget: generatedCases,
				defaultCases,
			}) + '\n',
		);
		return;
	}
	coverage.assertAllReached('Generated person CLI refresh outcomes');
});
