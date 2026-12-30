import {
	member,
	organizationAuthorizationRevisions as organizationFence,
	user,
} from '@agent-collaboration/sign-in-core';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import {
	refusedCliAnswer,
	retryableCliAnswer,
	type CliCredentials,
	type CliMac,
	type LinkMintAnswer,
} from '#sign-in-test-support/refresh-chains/person-cli-client';
import {
	dayMs,
	hourMs,
	refreshTokenDigest,
	startPersonCliHost,
	type PersonCliHost,
	type StoredCliLogin,
	type StoredRefreshToken,
} from '#sign-in-test-support/refresh-chains/person-cli-host';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { initialTime, ownerEmail } from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import {
	acceptLocalInvitations,
	inviteLocalPerson,
} from '#sign-in-test-support/test-fixtures/local-owner-organization';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();

const loginLifetimeMs = 30 * dayMs;
let host: PersonCliHost;

beforeAll(async () => {
	host = await startPersonCliHost();
});
beforeEach(async () => {
	await host.restoreBrowser();
});
afterAll(async () => {
	await host?.close();
});

async function refreshed(mac: CliMac, refreshToken: string): Promise<CliCredentials> {
	const issued = await host.credentials(await host.client.refresh(mac, refreshToken), mac);
	expect(issued.claims.sid).toBe(mac.loginId);
	expect(issued.claims.sub).toBe(mac.personId);
	expect(issued.claims.organization_id).toBe(mac.organizationId);
	return issued;
}

async function requireLogin(mac: CliMac): Promise<StoredCliLogin> {
	const login = await host.storedLogin(mac.loginId);
	if (login === undefined) throw new Error('The CLI login is not stored');
	return login;
}

async function requireRefreshRow(mac: CliMac, refreshToken: string): Promise<StoredRefreshToken> {
	const digest = refreshTokenDigest(refreshToken);
	const row = (await host.storedChain(mac.loginId)).find((stored) => stored.token === digest);
	if (row === undefined) throw new Error('The refresh token is not stored in its login');
	return row;
}

function mint(
	mac: CliMac,
	accessToken: string,
	surface: 'cli' | 'tui-gateway' = 'cli',
	organizationId: string = mac.organizationId,
): Promise<LinkMintAnswer> {
	return host.client.mintLink(mac, { accessToken, surface, organizationId });
}

async function requireEnded(mac: CliMac, refreshToken: string): Promise<void> {
	expect(await host.client.refresh(mac, refreshToken)).toEqual(refusedCliAnswer('invalid_grant'));
	expect(await host.storedChain(mac.loginId)).toEqual([]);
	expect((await requireLogin(mac)).revokedAt).toBeInstanceOf(Date);
}

it('C1 answers a lost rotation twelve hours later with the same successor and moves both expiries', async () => {
	const mac = await host.signIn('loopback');
	const lost = await refreshed(mac, mac.refreshToken);
	await host.setTime(initialTime + 12 * hourMs);

	const retried = await refreshed(mac, mac.refreshToken);

	expect(retried.refreshToken).toBe(lost.refreshToken);
	expect(retried.accessToken).not.toBe(lost.accessToken);
	const slidTo = host.nowMs() + loginLifetimeMs;
	expect((await requireLogin(mac)).expiresAt.getTime()).toBe(slidTo);
	expect((await requireRefreshRow(mac, lost.refreshToken)).expiresAt.getTime()).toBe(slidTo);
	expect(retried.claims.session_expires_at_ms).toBe(slidTo);
});

it('C1 still answers a lost rotation after the presented token itself has expired, until its successor is used', async () => {
	const mac = await host.signIn('device-code');
	await host.setTime(initialTime + 29 * dayMs);
	const lost = await refreshed(mac, mac.refreshToken);
	await host.setTime(initialTime + 32 * dayMs);
	expect((await requireRefreshRow(mac, mac.refreshToken)).expiresAt.getTime()).toBeLessThan(
		host.nowMs(),
	);

	const retried = await refreshed(mac, mac.refreshToken);

	expect(retried.refreshToken).toBe(lost.refreshToken);
	const dayMarkSixtyTwo = initialTime + 62 * dayMs;
	expect((await requireLogin(mac)).expiresAt.getTime()).toBe(dayMarkSixtyTwo);
	expect((await requireRefreshRow(mac, lost.refreshToken)).expiresAt.getTime()).toBe(
		dayMarkSixtyTwo,
	);
	expect((await requireRefreshRow(mac, mac.refreshToken)).rotationReplayResponse).toMatch(
		/^v1:[\w-]+$/u,
	);

	// Using the successor proves it arrived, so the older record of it is erased.
	await refreshed(mac, retried.refreshToken);
	expect(await requireRefreshRow(mac, mac.refreshToken)).toMatchObject({
		rotationReplayResponse: null,
		rotationReplayExpiresAt: null,
	});
});

it('C1 gives parallel refreshes of one token the same successor', async () => {
	const mac = await host.signIn('loopback');
	const answers = await Promise.all(
		Array.from({ length: 3 }, () => refreshed(mac, mac.refreshToken)),
	);
	expect(new Set(answers.map((answer) => answer.refreshToken)).size).toBe(1);
	expect(await host.storedChain(mac.loginId)).toHaveLength(2);
});

it('C1 keeps the presented token usable when a rotation or a replay cannot be stored', async () => {
	const mac = await host.signIn('loopback');
	const { database } = host.fixture.harness;
	const refreshWithoutLoginWrites = async (): Promise<unknown> => {
		await database.run(sql`CREATE TRIGGER fail_person_cli_login_update
			BEFORE UPDATE ON person_cli_login
			BEGIN SELECT RAISE(ABORT, 'forced login update failure'); END`);
		try {
			return await host.client.refresh(mac, mac.refreshToken);
		} finally {
			await database.run(sql`DROP TRIGGER fail_person_cli_login_update`);
		}
	};
	const before = await host.storedChain(mac.loginId);
	expect(await refreshWithoutLoginWrites()).toEqual(retryableCliAnswer);
	expect(await host.storedChain(mac.loginId)).toEqual(before);
	const successor = await refreshed(mac, mac.refreshToken);
	await host.setTime(initialTime + hourMs);
	expect(await refreshWithoutLoginWrites()).toEqual(retryableCliAnswer);
	expect((await refreshed(mac, mac.refreshToken)).refreshToken).toBe(successor.refreshToken);
});

it('C1 refuses a refresh for another audience without using the token', async () => {
	const mac = await host.signIn('loopback');
	const answer = await host.client.token(mac, {
		grant_type: 'refresh_token',
		refresh_token: mac.refreshToken,
		resource: host.fixture.harness.target.managementAudience,
	});
	expect(answer).toMatchObject(refusedCliAnswer('invalid_target'));
	await refreshed(mac, mac.refreshToken);
});

it.each(['loopback', 'device-code'] as const)(
	'C2 keeps a %s login working for five weeks after an immediate browser sign-out, until thirty idle days',
	async (method) => {
		const mac = await host.signIn(method);
		await host.signOutBrowser();
		expect(await mint(mac, mac.accessToken, 'cli')).toBe('minted');
		expect(await mint(mac, mac.accessToken, 'tui-gateway')).toBe('minted');
		let held = mac.refreshToken;
		for (const day of [0, 1, 8, 15, 22, 29, 35]) {
			await host.setTime(initialTime + day * dayMs);
			const next = await refreshed(mac, held);
			expect(await mint(mac, next.accessToken, 'cli'), `day ${day}`).toBe('minted');
			expect(await mint(mac, next.accessToken, 'tui-gateway'), `day ${day}`).toBe('minted');
			held = next.refreshToken;
		}
		await host.setTime(initialTime + (35 + 31) * dayMs);
		expect(await host.client.refresh(mac, held)).toEqual(refusedCliAnswer('invalid_grant'));
	},
);

it.each(['another organization', 'no organization'] as const)(
	'C2 keeps the login in its own organization after the browser selects %s',
	async (selection) => {
		const mac = await host.signIn('loopback');
		await host.selectBrowserOrganization(
			selection === 'no organization' ? null : host.otherOrganizationId,
		);
		const next = await refreshed(mac, mac.refreshToken);
		expect(await mint(mac, next.accessToken)).toBe('minted');
		expect(await mint(mac, next.accessToken, 'cli', host.otherOrganizationId)).toBe(
			'403 organization-refused',
		);
	},
);

it('C3 ends only the Mac whose used token is replayed late', async () => {
	const replayed = await host.signIn('loopback');
	const sibling = await host.signIn('device-code');
	const second = await refreshed(replayed, replayed.refreshToken);
	const third = await refreshed(replayed, second.refreshToken);

	await requireEnded(replayed, replayed.refreshToken);

	expect(await host.client.refresh(replayed, third.refreshToken)).toEqual(
		refusedCliAnswer('invalid_grant'),
	);
	expect(await mint(replayed, third.accessToken)).toBe('401 session-required');
	const siblingNext = await refreshed(sibling, sibling.refreshToken);
	expect(await mint(sibling, siblingNext.accessToken)).toBe('minted');
});

it('C3 ends a login whose rotated token is presented with another key, and not one whose active token is', async () => {
	const stolen = await host.signIn('loopback');
	const sibling = await host.signIn('loopback');
	await refreshed(stolen, stolen.refreshToken);

	await requireEnded({ ...stolen, key: sibling.key }, stolen.refreshToken);

	expect(await host.client.refresh({ ...sibling, key: stolen.key }, sibling.refreshToken)).toEqual(
		refusedCliAnswer('invalid_dpop_proof'),
	);
	await refreshed(sibling, sibling.refreshToken);
});

it('C4 refuses a removed member’s refresh, replay and unexpired access token at once', async () => {
	const { harness } = host.fixture;
	const ownerCookie = host.fixture.cookie;
	const email = 'cli-member@example.invalid';
	await inviteLocalPerson({ auth: harness.auth, database: harness.database, email });
	const personId = await signInConfirmedPeopleBrowser({ harness, email });
	await acceptLocalInvitations({ auth: harness.auth, database: harness.database, email });
	expect(
		(await peoplePost(harness, 'set-active', { organizationId: host.organizationId })).status,
	).toBe(200);
	const mac = await host.signIn('loopback', harness.cookie());
	expect(mac.personId).toBe(personId);
	harness.useBrowser(ownerEmail);
	const next = await refreshed(mac, mac.refreshToken);
	expect(await mint(mac, next.accessToken)).toBe('minted');

	const removed = await peoplePost(
		harness,
		'remove-member',
		{ organizationId: host.organizationId, memberIdOrEmail: email },
		ownerCookie,
	);

	expect(removed.status).toBe(200);
	expect(await harness.database.select().from(member).where(eq(member.userId, personId))).toEqual(
		[],
	);
	expect(await mint(mac, next.accessToken)).toBe('403 organization-refused');
	for (const token of [mac.refreshToken, next.refreshToken])
		expect(await host.client.refresh(mac, token)).toMatchObject(refusedCliAnswer('invalid_grant'));

	await harness.database.delete(user).where(eq(user.id, personId));
	expect(await host.client.refresh(mac, next.refreshToken)).toEqual(
		refusedCliAnswer('invalid_grant'),
	);
	expect(await mint(mac, next.accessToken)).toBe('401 session-required');
});

it('C4 refuses while the person is unverified or the organization is stopped, without using the token', async () => {
	const { database } = host.fixture.harness;
	const mac = await host.signIn('device-code');
	const requireRefused = async (mintRefusal: LinkMintAnswer): Promise<void> => {
		expect(await host.client.refresh(mac, mac.refreshToken)).toMatchObject(
			refusedCliAnswer('invalid_grant'),
		);
		expect(await mint(mac, mac.accessToken)).toBe(mintRefusal);
	};
	const isOwner = eq(user.id, mac.personId);
	const isOrganization = eq(organizationFence.id, host.organizationId);

	try {
		await database.update(user).set({ emailVerified: false }).where(isOwner);
		await requireRefused('401 session-required');
		await database.update(user).set({ emailVerified: true }).where(isOwner);
		for (const state of ['stopped', 'deleted'] as const) {
			await database.update(organizationFence).set({ state }).where(isOrganization);
			await requireRefused('403 organization-refused');
		}
	} finally {
		await database.update(user).set({ emailVerified: true }).where(isOwner);
		await database.update(organizationFence).set({ state: 'active' }).where(isOrganization);
	}

	await refreshed(mac, mac.refreshToken);
});

it.each(['the previous permission policy', 'a role this build does not know'] as const)(
	'answers a refresh and a replay under %s as retryable, without using the token',
	async (skew) => {
		const { database } = host.fixture.harness;
		const active = await host.signIn('loopback');
		const replayed = await host.signIn('device-code');
		const successor = await refreshed(replayed, replayed.refreshToken);
		const isOrganization = eq(organizationFence.id, host.organizationId);
		const isMembership = and(
			eq(member.organizationId, host.organizationId),
			eq(member.userId, active.personId),
		);
		const [fence] = await database.select().from(organizationFence).where(isOrganization);
		const [membership] = await database.select().from(member).where(isMembership);
		if (fence === undefined || membership === undefined)
			throw new Error('The owner has no organization to skew');
		const readStored = async (): Promise<readonly unknown[]> =>
			Promise.all(
				[active, replayed].flatMap((mac) => [
					host.storedLogin(mac.loginId),
					host.storedChain(mac.loginId),
				]),
			);
		const before = await readStored();

		try {
			if (skew === 'the previous permission policy')
				await database
					.update(organizationFence)
					.set({ permissionPolicyDigest: 'e'.repeat(64) })
					.where(isOrganization);
			else await database.update(member).set({ role: 'unknown-role' }).where(isMembership);

			for (const mac of [active, replayed])
				expect(await host.client.refresh(mac, mac.refreshToken)).toEqual(retryableCliAnswer);
			expect(await readStored()).toEqual(before);
		} finally {
			await database
				.update(organizationFence)
				.set({ permissionPolicyDigest: fence.permissionPolicyDigest })
				.where(isOrganization);
			await database.update(member).set({ role: membership.role }).where(isMembership);
		}

		await refreshed(active, active.refreshToken);
		expect((await refreshed(replayed, replayed.refreshToken)).refreshToken).toBe(
			successor.refreshToken,
		);
	},
);

it('C4 signs out one Mac through the revocation endpoint with machine login off', async () => {
	const signedOut = await host.signIn('loopback');
	const sibling = await host.signIn('loopback');
	expect(await mint(signedOut, signedOut.accessToken)).toBe('minted');

	expect(await host.client.revoke(signedOut.address, signedOut.refreshToken)).toEqual({
		status: 200,
		retryAfter: null,
		body: null,
	});

	// The browser session that approved it is still live, and lends the login nothing.
	expect(await mint(signedOut, signedOut.accessToken)).toBe('401 session-required');
	await requireEnded(signedOut, signedOut.refreshToken);
	const next = await refreshed(sibling, sibling.refreshToken);
	expect(await mint(sibling, next.accessToken)).toBe('minted');
	// Revoking again, or an unknown token, says the same and changes nothing.
	for (const token of [signedOut.refreshToken, 'fixture-only-unissued-token'])
		expect((await host.client.revoke(signedOut.address, token)).status).toBe(200);
	await refreshed(sibling, next.refreshToken);
});

it('C4 signs out one Mac when a token it already used is revoked', async () => {
	const mac = await host.signIn('loopback');
	const sibling = await host.signIn('loopback');
	const next = await refreshed(mac, mac.refreshToken);
	expect((await host.client.revoke(mac.address, mac.refreshToken)).status).toBe(200);
	await requireEnded(mac, next.refreshToken);
	await refreshed(sibling, sibling.refreshToken);
});

it('C4 carries a fresher browser confirmation into the next refresh', async () => {
	const { harness } = host.fixture;
	const mac = await host.signIn('loopback');
	const before = await refreshed(mac, mac.refreshToken);
	await host.setTime(initialTime + 20 * 60 * 1000);
	harness.useBrowser(ownerEmail);
	const confirmed = await harness.totpAuthenticator.confirmApp(ownerEmail, (pathname, init) => {
		const headers = new Headers(init?.headers);
		headers.set('cookie', host.fixture.cookie);
		return harness.auth(pathname, { ...init, headers });
	});
	expect(confirmed.ok).toBe(true);
	const after = await refreshed(mac, before.refreshToken);
	expect(before.claims.second_factor_at).toEqual(expect.any(Number));
	expect(after.claims.second_factor_at).toBe(Math.floor(host.nowMs() / 1000));
	expect(after.claims.second_factor_at).toBeGreaterThan(before.claims.second_factor_at ?? 0);
});

it('answers a loopback sign-in whose login cannot be stored as retryable and releases no credential', async () => {
	const { database } = host.fixture.harness;
	await database.run(sql`CREATE TRIGGER fail_person_cli_login_insert
		BEFORE INSERT ON person_cli_login
		BEGIN SELECT RAISE(ABORT, 'forced login insert failure'); END`);
	try {
		expect((await host.exchangeLoopbackCode()).answer).toEqual(retryableCliAnswer);
	} finally {
		await database.run(sql`DROP TRIGGER fail_person_cli_login_insert`);
	}
	await host.signIn('loopback');
});
