import {
	member,
	fleetPermissionPolicyDigest,
	organizationAuthorizationRevisions as organizationFence,
	personOrganizationAuthorizationRevisions as personFence,
	signInSchema,
	user,
	type PersonProofKey,
} from '@agent-collaboration/sign-in-core';
import { and, eq, sql } from 'drizzle-orm';
import { expect } from 'vitest';

import type { ReachTracker } from '#sign-in-test-support/fuzz/reach-assertions';
import {
	retryableCliAnswer,
	type CliAnswer,
	type CliMac,
} from '#sign-in-test-support/refresh-chains/person-cli-client';
import {
	dayMs,
	hourMs,
	refreshTokenDigest,
	type CliSignInMethod,
	type PersonCliHost,
} from '#sign-in-test-support/refresh-chains/person-cli-host';
import {
	cliLoginIsLive,
	cliLoginLifetimeMs,
	currentCliToken,
	expectCliRefresh,
	expectCliTicket,
	fullAuthority,
	previousCliToken,
	recordCliLoginEnded,
	recordCliRefresh,
	startCliLogin,
	type CliAuthorityModel,
	type CliLoginModel,
	type CliRefreshAttempt,
	type CliRefreshExpectation,
	type CliRefreshFault,
} from '#sign-in-test-support/refresh-chains/person-cli-refresh-state-model';
import { controlledSignInIds } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';

export const cliLoginOutcomes = [
	'rotated',
	'replayedWithinAnHour',
	'replayedAfterTwelveHours',
	'replayedPastPredecessorExpiry',
	// Sent together. That they also meet inside the store is the storage race's to prove.
	'refreshesSentTogether',
	'refreshedAfterBrowserSignOut',
	'refreshedAfterOrganizationSwitch',
	'replayedAfterBrowserSignOut',
	'replayedAfterOrganizationSwitch',
	'siblingRefreshedAfterOtherEnded',
	'endedByUsedToken',
	'endedByWrongKeyReplay',
	'endedByReplayPastSuccessorExpiry',
	'endedByRevocation',
	'refusedWrongKeyActive',
	'refusedIdleLogin',
	'personVerifiedLost',
	'memberOfOrganizationLost',
	'organizationActiveLost',
	'personActiveInOrganizationLost',
	'policyCurrentLost',
	'refusedUnknownToken',
	'retriedRotation',
	'retriedReplay',
	'retriedReuse',
	'retriedRevocation',
	'retriedUnsignedRotation',
	'retriedUnsignedReplay',
	'mintedCliTicket',
	'mintedGatewayTicket',
	'refusedAgedToken',
	'refusedCliTicketAfterEnd',
	'refusedGatewayTicketAfterEnd',
	'refusedCliTicketWithoutAuthority',
	'refusedGatewayTicketWithoutAuthority',
] as const;
type CliLoginOutcome = (typeof cliLoginOutcomes)[number];
export type CliLoginCoverage = ReachTracker<CliLoginOutcome>;

export const macNames = ['laptop', 'desktop'] as const;
export type MacName = (typeof macNames)[number];
const signInMethods: Readonly<Record<MacName, CliSignInMethod>> = {
	laptop: 'loopback',
	desktop: 'device-code',
};

interface MacState {
	readonly mac: CliMac;
	readonly login: CliLoginModel;
	readonly accessToken: string;
	readonly accessTokenIssuedAtMs: number;
	/** When the current token replaced the one before it. */
	readonly rotatedAtMs: number;
	/** When the token before the current one was issued. */
	readonly previousIssuedAtMs: number;
}
export interface CliLoginSequence {
	readonly host: PersonCliHost;
	/** The owner's membership row, put back exactly when it is restored. */
	readonly membership: typeof member.$inferSelect;
	/** A proof key that belongs to no login. */
	readonly foreignKey: PersonProofKey;
	readonly coverage: CliLoginCoverage;
	readonly macs: Record<MacName, MacState>;
	authority: CliAuthorityModel;
	browser: 'signed-in' | 'signed-out';
	browserOrganization: 'same' | 'changed';
	/** A login ended while the other one was live. */
	oneEnded: boolean;
}

export const unknownToken = 'fixture-only-unissued-token';

/** A long sequence stands still in time, so no two requests share one address's rate limit. */
function fromNewAddress(mac: CliMac): CliMac {
	return { ...mac, address: controlledSignInIds.nextId() };
}

export async function setAuthority(
	state: CliLoginSequence,
	authority: CliAuthorityModel,
): Promise<void> {
	const { database } = state.host.fixture.harness;
	await database
		.update(user)
		.set({ emailVerified: authority.personVerified })
		.where(eq(user.id, state.membership.userId));
	await database
		.update(organizationFence)
		.set({
			state: authority.organizationActive ? 'active' : 'stopped',
			permissionPolicyDigest: authority.policyCurrent
				? fleetPermissionPolicyDigest
				: 'fixture-only-other-policy',
		})
		.where(eq(organizationFence.id, state.host.organizationId));
	await database
		.update(personFence)
		.set({ state: authority.personActiveInOrganization ? 'active' : 'inactive' })
		.where(
			and(
				eq(personFence.organizationId, state.host.organizationId),
				eq(personFence.personId, state.membership.userId),
			),
		);
	await (authority.memberOfOrganization
		? database.insert(member).values(state.membership).onConflictDoNothing()
		: database
				.delete(member)
				.where(
					and(
						eq(member.organizationId, state.host.organizationId),
						eq(member.userId, state.membership.userId),
					),
				));
	state.authority = authority;
}

async function signInMac(host: PersonCliHost, name: MacName): Promise<MacState> {
	const mac = await host.signIn(signInMethods[name]);
	const nowMs = host.nowMs();
	return {
		mac,
		login: startCliLogin(mac.refreshToken, nowMs),
		accessToken: mac.accessToken,
		accessTokenIssuedAtMs: nowMs,
		rotatedAtMs: nowMs,
		previousIssuedAtMs: nowMs,
	};
}

export async function startCliLoginSequence(
	props: Pick<CliLoginSequence, 'host' | 'membership' | 'foreignKey' | 'coverage'>,
): Promise<CliLoginSequence> {
	const { host } = props;
	await host.restoreBrowser();
	const laptop = await signInMac(host, 'laptop');
	return {
		...props,
		macs: { laptop, desktop: await signInMac(host, 'desktop') },
		authority: fullAuthority,
		browser: 'signed-in',
		browserOrganization: 'same',
		oneEnded: false,
	};
}

/**
 * Gives one Mac a working login again when its own is over. Without this, most of a sequence
 * would only repeat refusals once both logins had ended.
 */
export async function ensureWorkingLogin(state: CliLoginSequence, name: MacName): Promise<void> {
	await setAuthority(state, fullAuthority);
	if (cliLoginIsLive(state.macs[name].login, state.host.nowMs())) return;
	await state.host.renewBrowser();
	state.browser = 'signed-in';
	state.browserOrganization = 'same';
	state.oneEnded = false;
	state.macs[name] = await signInMac(state.host, name);
}

async function whileLoginRowsCannotChange<TResult>(
	state: CliLoginSequence,
	run: () => Promise<TResult>,
): Promise<TResult> {
	const { database } = state.host.fixture.harness;
	await database.run(sql`CREATE TRIGGER hegel_fail_person_cli_login_update
		BEFORE UPDATE ON person_cli_login
		BEGIN SELECT RAISE(ABORT, 'forced login update failure'); END`);
	try {
		return await run();
	} finally {
		await database.run(sql`DROP TRIGGER hegel_fail_person_cli_login_update`);
	}
}

async function whileNothingCanBeSigned<TResult>(
	state: CliLoginSequence,
	run: () => Promise<TResult>,
): Promise<TResult> {
	const { database } = state.host.fixture.harness;
	const { jwks } = signInSchema;
	const [key, ...others] = await database
		.select({ id: jwks.id, privateKey: jwks.privateKey })
		.from(jwks);
	if (key === undefined || others.length > 0) throw new Error('Expected exactly one signing key');
	const isKey = eq(jwks.id, key.id);
	await database.update(jwks).set({ privateKey: 'malformed-test-key' }).where(isKey);
	try {
		return await run();
	} finally {
		await database.update(jwks).set({ privateKey: key.privateKey }).where(isKey);
	}
}

function withFault<TResult>(
	state: CliLoginSequence,
	fault: CliRefreshFault,
	run: () => Promise<TResult>,
): Promise<TResult> {
	switch (fault) {
		case 'none':
			return run();
		case 'login-not-writable':
			return whileLoginRowsCannotChange(state, run);
		case 'cannot-sign':
			return whileNothingCanBeSigned(state, run);
		default:
			return fault satisfies never;
	}
}

/** What an answer proves once it is found right, read before the answer changes the login. */
function refreshOutcomes(
	state: CliLoginSequence,
	name: MacName,
	attempt: CliRefreshAttempt,
	expected: CliRefreshExpectation,
): readonly CliLoginOutcome[] {
	const { login, rotatedAtMs, previousIssuedAtMs } = state.macs[name];
	const nowMs = state.host.nowMs();
	const isCurrent = attempt.token === currentCliToken(login);
	switch (expected.kind) {
		case 'issue-new':
			return [
				'rotated',
				...whenOutcome(state.browser === 'signed-out', 'refreshedAfterBrowserSignOut'),
				...whenOutcome(state.browserOrganization === 'changed', 'refreshedAfterOrganizationSwitch'),
				...whenOutcome(state.oneEnded, 'siblingRefreshedAfterOtherEnded'),
			];
		case 'issue-same': {
			const asleepMs = nowMs - rotatedAtMs;
			return [
				...whenOutcome(asleepMs <= hourMs, 'replayedWithinAnHour'),
				...whenOutcome(asleepMs >= 12 * hourMs, 'replayedAfterTwelveHours'),
				// A token never lives past thirty days from its issue unless its own login slid it, and a
				// used token is never slid again.
				...whenOutcome(
					nowMs >= previousIssuedAtMs + cliLoginLifetimeMs && asleepMs >= cliLoginLifetimeMs,
					'replayedPastPredecessorExpiry',
				),
				...whenOutcome(state.browser === 'signed-out', 'replayedAfterBrowserSignOut'),
				...whenOutcome(state.browserOrganization === 'changed', 'replayedAfterOrganizationSwitch'),
			];
		}
		case 'retry':
			// The policy alone would explain this answer, so it is no witness for a stored or signing fault.
			if (!state.authority.policyCurrent) return [];
			if (attempt.fault === 'cannot-sign')
				return [isCurrent ? 'retriedUnsignedRotation' : 'retriedUnsignedReplay'];
			if (isCurrent) return ['retriedRotation'];
			return attempt.token === previousCliToken(login) &&
				attempt.holdsLoginKey &&
				cliLoginIsLive(login, nowMs)
				? ['retriedReplay']
				: ['retriedReuse'];
		case 'ends-login':
			if (attempt.token !== previousCliToken(login)) return ['endedByUsedToken'];
			return [attempt.holdsLoginKey ? 'endedByReplayPastSuccessorExpiry' : 'endedByWrongKeyReplay'];
		case 'refused':
			if (expected.error === 'invalid_dpop_proof') return ['refusedWrongKeyActive'];
			if (!login.tokens.includes(attempt.token)) return ['refusedUnknownToken'];
			return whenOutcome(!login.ended && !cliLoginIsLive(login, nowMs), 'refusedIdleLogin');
		default:
			return expected satisfies never;
	}
}

function whenOutcome(holds: boolean, outcome: CliLoginOutcome): readonly CliLoginOutcome[] {
	return holds ? [outcome] : [];
}

/** Records an answer the model says must carry credentials for exactly this login. */
async function recordIssued(
	state: CliLoginSequence,
	name: MacName,
	answer: CliAnswer,
	successor: string | undefined,
): Promise<string> {
	const current = state.macs[name];
	const { mac, login } = current;
	const issued = await state.host.credentials(answer, mac);
	const nowMs = state.host.nowMs();
	expect(issued.claims.sid, 'the same login').toBe(mac.loginId);
	expect(issued.claims.sub, 'the same person').toBe(mac.personId);
	expect(issued.claims.organization_id, 'the approved organization').toBe(mac.organizationId);
	expect(issued.claims.session_expires_at_ms, 'thirty days from this refresh').toBe(
		nowMs + cliLoginLifetimeMs,
	);
	if (successor === undefined)
		expect(login.tokens.includes(issued.refreshToken), 'a rotation issues a new token').toBe(false);
	else expect(issued.refreshToken === successor, 'a replay returns the same successor').toBe(true);
	const rotated = issued.refreshToken !== currentCliToken(login);
	state.macs[name] = {
		mac,
		login: recordCliRefresh(login, issued.refreshToken, nowMs),
		accessToken: issued.accessToken,
		accessTokenIssuedAtMs: nowMs,
		rotatedAtMs: rotated ? nowMs : current.rotatedAtMs,
		previousIssuedAtMs: rotated ? current.rotatedAtMs : current.previousIssuedAtMs,
	};
	return issued.refreshToken;
}

function recordEnded(state: CliLoginSequence, name: MacName): void {
	const other = name === 'laptop' ? 'desktop' : 'laptop';
	if (cliLoginIsLive(state.macs[other].login, state.host.nowMs())) state.oneEnded = true;
	state.macs[name] = {
		...state.macs[name],
		login: recordCliLoginEnded(state.macs[name].login),
	};
}

export async function present(
	state: CliLoginSequence,
	name: MacName,
	attempt: CliRefreshAttempt,
): Promise<void> {
	const { login } = state.macs[name];
	const mac = fromNewAddress(state.macs[name].mac);
	const expected = expectCliRefresh(login, attempt, state.authority, state.host.nowMs());
	const send = (): Promise<CliAnswer> =>
		state.host.client.refresh(
			{ address: mac.address, key: attempt.holdsLoginKey ? mac.key : state.foreignKey },
			attempt.token,
		);
	const outcomes = refreshOutcomes(state, name, attempt, expected);
	await requireExpectedAnswer(state, name, expected, await withFault(state, attempt.fault, send));
	for (const outcome of outcomes) state.coverage.mark(outcome);
}

/** Checks an answer against the model, then moves the model as that answer moves the login. */
async function requireExpectedAnswer(
	state: CliLoginSequence,
	name: MacName,
	expected: CliRefreshExpectation,
	answer: CliAnswer,
): Promise<void> {
	switch (expected.kind) {
		case 'issue-new':
		case 'issue-same':
			await recordIssued(
				state,
				name,
				answer,
				expected.kind === 'issue-same' ? expected.successor : undefined,
			);
			return;
		case 'retry':
			expect(answer, 'a fault here is retryable').toEqual(retryableCliAnswer);
			return;
		case 'refused':
		case 'ends-login':
			expect(answer.status, expected.kind).toBe(400);
			// Some refusals add a reason beside the OAuth error.
			expect(answer.body, expected.kind).toMatchObject({
				error: expected.kind === 'refused' ? expected.error : 'invalid_grant',
			});
			if (expected.kind === 'ends-login') recordEnded(state, name);
			return;
		default:
			return expected satisfies never;
	}
}

export const healthy = { holdsLoginKey: true, fault: 'none' } as const;

export async function rotate(state: CliLoginSequence, name: MacName): Promise<void> {
	await present(state, name, { ...healthy, token: currentCliToken(state.macs[name].login) });
}

/** Every live login refreshes, asks again as if its answer had been lost, and takes its tickets. */
export async function useLiveLogins(state: CliLoginSequence): Promise<void> {
	for (const name of macNames) {
		if (!cliLoginIsLive(state.macs[name].login, state.host.nowMs())) continue;
		await present(state, name, { ...healthy, token: await loseReply(state, name) });
		await mintBothTickets(state, name);
	}
}

/** A rotation whose answer the Mac never received. */
export async function loseReply(state: CliLoginSequence, name: MacName): Promise<string> {
	const token = currentCliToken(state.macs[name].login);
	await rotate(state, name);
	return token;
}

export async function advance(state: CliLoginSequence, milliseconds: number): Promise<void> {
	await state.host.setTime(state.host.nowMs() + milliseconds);
}

export async function refreshConcurrently(
	state: CliLoginSequence,
	name: MacName,
	contenders: number,
): Promise<void> {
	const { mac, login } = state.macs[name];
	const token = currentCliToken(login);
	const answers = await Promise.all(
		Array.from({ length: contenders }, () => state.host.client.refresh(fromNewAddress(mac), token)),
	);
	const [first, ...others] = answers;
	if (first === undefined) throw new Error('A race needs a contender');
	const successor = await recordIssued(state, name, first, undefined);
	for (const other of others) await recordIssued(state, name, other, successor);
	state.coverage.mark('refreshesSentTogether');
}

export async function replayPastPredecessorExpiry(
	state: CliLoginSequence,
	name: MacName,
): Promise<void> {
	const token = await loseReply(state, name);
	await advance(state, 29 * dayMs);
	await present(state, name, { ...healthy, token });
	await advance(state, 2 * dayMs);
	await present(state, name, { ...healthy, token });
}

export async function revoke(
	state: CliLoginSequence,
	name: MacName,
	token: string,
	storeFails: boolean,
): Promise<void> {
	const { mac, login } = state.macs[name];
	const send = (): Promise<CliAnswer> =>
		state.host.client.revoke(fromNewAddress(mac).address, token);
	const answer = await withFault(state, storeFails ? 'login-not-writable' : 'none', send);
	const ends = !login.ended && login.tokens.includes(token);
	if (ends && storeFails) {
		expect(answer, 'a revocation that was not stored is retryable').toEqual(retryableCliAnswer);
		state.coverage.mark('retriedRevocation');
		return;
	}
	expect(answer, 'revocation').toEqual({ status: 200, retryAfter: null, body: null });
	if (!ends) return;
	recordEnded(state, name);
	state.coverage.mark('endedByRevocation');
}

async function mintTicket(
	state: CliLoginSequence,
	name: MacName,
	surface: 'cli' | 'tui-gateway',
): Promise<void> {
	const { mac, login, accessToken, accessTokenIssuedAtMs } = state.macs[name];
	const { coverage } = state;
	const nowMs = state.host.nowMs();
	const expected = expectCliTicket(login, accessTokenIssuedAtMs, state.authority, nowMs);
	const answer = await state.host.client.mintLink(fromNewAddress(mac), {
		accessToken,
		surface,
		organizationId: mac.organizationId,
	});
	expect(answer, `${surface} ticket`).toBe(expected);
	const isCli = surface === 'cli';
	if (expected === 'minted') coverage.mark(isCli ? 'mintedCliTicket' : 'mintedGatewayTicket');
	else if (expected === '401 proof-refused') coverage.mark('refusedAgedToken');
	else if (!cliLoginIsLive(login, nowMs))
		coverage.mark(isCli ? 'refusedCliTicketAfterEnd' : 'refusedGatewayTicketAfterEnd');
	else
		coverage.mark(
			isCli ? 'refusedCliTicketWithoutAuthority' : 'refusedGatewayTicketWithoutAuthority',
		);
}

export async function mintBothTickets(state: CliLoginSequence, name: MacName): Promise<void> {
	await mintTicket(state, name, 'cli');
	await mintTicket(state, name, 'tui-gateway');
}

export const authorityLosses = [
	'personVerified',
	'memberOfOrganization',
	'organizationActive',
	'personActiveInOrganization',
	'policyCurrent',
] as const satisfies readonly (keyof CliAuthorityModel)[];

/** Takes one authority away: the next refresh and a replay issue nothing and use up neither token. */
export async function refreshWithout(
	state: CliLoginSequence,
	name: MacName,
	lost: string,
	authority: (typeof authorityLosses)[number],
): Promise<void> {
	await setAuthority(state, { ...fullAuthority, [authority]: false });
	for (const token of [currentCliToken(state.macs[name].login), lost])
		await present(state, name, { ...healthy, token });
	state.coverage.mark(`${authority}Lost`);
}

export async function changeBrowser(
	state: CliLoginSequence,
	change: 'sign-out' | 'other-organization' | 'no-organization',
): Promise<void> {
	if (change === 'sign-out') {
		await state.host.signOutBrowser();
		state.browser = 'signed-out';
		return;
	}
	await state.host.selectBrowserOrganization(
		change === 'no-organization' ? null : state.host.otherOrganizationId,
	);
	state.browserOrganization = 'changed';
}

/** Both logins, after every step: whatever happened to one must not have touched the other. */
export async function requireStoredLogins(state: CliLoginSequence): Promise<void> {
	for (const name of macNames) {
		const { mac, login } = state.macs[name];
		const [stored, chain] = await Promise.all([
			state.host.storedLogin(mac.loginId),
			state.host.storedChain(mac.loginId),
		]);
		expect(stored?.organizationId, `${name} organization`).toBe(mac.organizationId);
		expect(stored?.revokedAt === null, `${name} is not ended`).toBe(!login.ended);
		if (login.ended) {
			expect(chain, `${name} has no refresh token left`).toEqual([]);
			continue;
		}
		expect(stored?.expiresAt.getTime(), `${name} expiry`).toBe(login.expiresAtMs);
		expect(chain, `${name} refresh tokens`).toHaveLength(login.tokens.length);
		for (const token of login.tokens) {
			const row = chain.find((candidate) => candidate.token === refreshTokenDigest(token));
			const isCurrent = token === currentCliToken(login);
			if (row === undefined) throw new Error(`${name} has a refresh token that is not stored`);
			expect(row.revoked === null, `${name} has one usable token`).toBe(isCurrent);
			if (isCurrent) expect(row.expiresAt.getTime()).toBe(login.expiresAtMs);
			// Only the token before the current one can still be answered; older records are erased.
			expect(row.rotationReplayResponse !== null, `${name} replay record`).toBe(
				token === previousCliToken(login),
			);
		}
	}
}
