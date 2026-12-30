import {
	oauthRefreshToken,
	personCliLogin,
	session,
	uuid7Schema,
} from '@agent-collaboration/sign-in-core';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { CliAnswer } from '#sign-in-test-support/refresh-chains/person-cli-client';
import {
	openCutover,
	signOutBrowser,
	type Cutover,
} from '#sign-in-test-support/refresh-chains/person-cli-cutover-cases';
import { postFromBrowser } from '#sign-in-test-support/refresh-chains/person-cli-upgrade-case';
import {
	cliUpgradeAtMs,
	refreshTokenAt0008,
	refreshTokenDigest,
	type CliUpgradeSeed,
	type SeededCli,
} from '#sign-in-test-support/refresh-chains/person-cli-upgrade-seed';
import {
	inspectBuiltStatement,
	type StorageCaseContext,
} from '#sign-in-test-support/storage-cases/storage-case-context';

const minuteMs = 60_000;

/** Whether the earlier Worker's last writes land before this version's own adoption, or after it. */
export type EarlierWorkerOverlap = 'before-adoption' | 'after-adoption';

/**
 * A rolling deploy: 0009 has been applied and the last release still rotates one person's and one
 * machine's token. The browser then signs out before any of this version's refreshes.
 */
export async function exerciseRollingDeploy(
	context: StorageCaseContext,
	seed: CliUpgradeSeed,
	overlap: EarlierWorkerOverlap,
): Promise<unknown> {
	const cutover = await openCutover(context, seed);
	const { soleOrganization, machine } = seed;
	const database = context.openDatabase();
	const [machineToken] = await database
		.select({ id: oauthRefreshToken.id })
		.from(oauthRefreshToken)
		.where(eq(oauthRefreshToken.token, refreshTokenDigest(machine.successorRefreshToken)));
	if (machineToken === undefined) throw new Error('The seeded machine has no current token');

	const firstAdoption = overlap === 'after-adoption' ? await cutover.adopt() : null;
	context.setTime(cliUpgradeAtMs + minuteMs);
	const personSuccessor = await rotateAsLastRelease(context, soleOrganization.refreshRowId);
	const machineSuccessor = await rotateAsLastRelease(context, machineToken.id);
	const stored = async (): Promise<unknown> => {
		const rows = await database
			.select({
				id: oauthRefreshToken.id,
				chainId: oauthRefreshToken.chainId,
				legacyAdoptionState: oauthRefreshToken.legacyAdoptionState,
			})
			.from(oauthRefreshToken)
			.where(
				inArray(oauthRefreshToken.id, [
					soleOrganization.refreshRowId,
					personSuccessor.id,
					machineSuccessor.id,
				]),
			)
			.orderBy(asc(oauthRefreshToken.id));
		const names = new Map<string | null, string | null>([
			[null, null],
			[soleOrganization.refreshRowId, 'used'],
			[personSuccessor.id, 'successor'],
			[machineSuccessor.id, 'machine'],
			[machine.enrollmentId, 'enrollment'],
		]);
		return Object.fromEntries(
			rows.map((row) => [
				names.get(row.id) ?? row.id,
				{ chain: names.get(row.chainId) ?? row.chainId, state: row.legacyAdoptionState },
			]),
		);
	};
	const written = await stored();
	const adoption = overlap === 'before-adoption' ? await cutover.adopt() : null;
	const signOut = await signOutBrowser(cutover, soleOrganization.cookie);
	const sessionsLeft = (
		await database
			.select({ id: session.id })
			.from(session)
			.where(eq(session.id, soleOrganization.sessionId))
	).length;
	const afterSignOut = await stored();
	const successor = holding(soleOrganization, personSuccessor);
	const refreshed = await cutover.named(successor, await cutover.refresh(successor));
	return {
		firstAdoption,
		written,
		adoption,
		signOut,
		sessionsLeft,
		afterSignOut,
		refreshed: {
			organizationKept: refreshed.organizationId === soleOrganization.organizationId,
			loginOwnsToken: refreshed.loginId === personSuccessor.id,
		},
		minted: await cutover.mint(successor, refreshed),
	};
}

/** What a late successor's own first refresh meets, after its browser chose another organization. */
export type LateSuccessorRefresh = 'undisturbed' | 'adoption-fails-once' | 'used-meanwhile';

/**
 * This version has already adopted every login when the last release rotates a Mac that was approved
 * for one of two organizations. The browser switches to the other one and stays signed in, so the
 * Mac's own refresh is the first thing that can still adopt the login.
 */
export async function exerciseLateSuccessorRefresh(
	context: StorageCaseContext,
	seed: CliUpgradeSeed,
	circumstance: LateSuccessorRefresh,
): Promise<unknown> {
	const cutover = await openCutover(context, seed);
	const { first, cookie, otherOrganizationId } = seed.twoMacs;
	const database = context.openDatabase();
	const firstAdoption = await cutover.adopt();
	context.setTime(cliUpgradeAtMs + minuteMs);
	const late = holding(first, await rotateAsLastRelease(context, first.refreshRowId));
	const switched = await postFromBrowser(cutover, cookie, {
		pathname: '/api/auth/organization/set-active',
		body: { organizationId: otherOrganizationId },
	});
	const written = await cutover.storedToken(late);

	let interference: unknown = null;
	if (circumstance === 'adoption-fails-once') {
		// Only the adoption names a login after its token. The login is inserted before this fails.
		await database.run(sql`CREATE TRIGGER fail_late_adoption
			BEFORE UPDATE OF chain_id ON oauthRefreshToken WHEN NEW.chain_id = NEW.id
			BEGIN SELECT RAISE(ABORT, 'fixture adoption fault'); END`);
		interference = {
			answer: await cutover.refresh(late),
			token: await cutover.storedToken(late),
			logins: (await database.select({ id: personCliLogin.id }).from(personCliLogin)).length,
		};
		await database.run(sql`DROP TRIGGER fail_late_adoption`);
	}
	let competing: CliAnswer | null = null;
	if (circumstance === 'used-meanwhile')
		context.beforeAtomic(async (group) => {
			// Only the adoption looks for machine tokens, by their reference.
			if (!inspectBuiltStatement(group[0]).sql.includes(' like ')) return;
			context.beforeAtomic(null);
			competing = await cutover.refresh(late);
		});
	const answer = await cutover.refresh(late);
	context.beforeAtomic(null);
	if (competing !== null)
		interference = {
			sameSuccessor: refreshTokenOf(competing) === refreshTokenOf(answer),
			...(await signedAndStored(context, cutover, { cli: late, answer: competing })),
		};
	const refreshed = await cutover.named(late, answer);
	return {
		firstAdoption,
		switched,
		written,
		interference,
		refreshed: await signedAndStored(context, cutover, { cli: late, answer }),
		loginOwnsToken: refreshed.loginId === late.refreshRowId,
		afterwards: await cutover.storedToken(late),
		minted: await cutover.mint(late, refreshed),
		loginsForSwitchedOrganization: (
			await database
				.select({ id: personCliLogin.id })
				.from(personCliLogin)
				.where(
					and(
						eq(personCliLogin.userId, late.personId),
						eq(personCliLogin.organizationId, otherOrganizationId),
					),
				)
		).length,
	};
}

/**
 * The same late write for a login whose session approved two organizations. Nothing says which one it
 * had, so its refresh takes the browser's, but never while the adoption has yet to look at it.
 */
export async function exerciseLateAmbiguousSuccessor(
	context: StorageCaseContext,
	seed: CliUpgradeSeed,
): Promise<unknown> {
	const cutover = await openCutover(context, seed);
	const { conflictingDeviceOrganizations: ambiguous, twoMacs } = seed;
	const database = context.openDatabase();
	await cutover.adopt();
	context.setTime(cliUpgradeAtMs + minuteMs);
	const late = holding(ambiguous, await rotateAsLastRelease(context, ambiguous.refreshRowId));
	await database
		.update(session)
		.set({ activeOrganizationId: twoMacs.otherOrganizationId })
		.where(eq(session.id, late.sessionId));
	const written = await cutover.storedToken(late);
	context.beforeAtomic(async (group) => {
		if (!inspectBuiltStatement(group[0]).sql.includes('"rotatedAt" = ')) return;
		context.beforeAtomic(null);
		await database
			.update(oauthRefreshToken)
			.set({ legacyAdoptionState: 'pending' })
			.where(eq(oauthRefreshToken.id, late.refreshRowId));
	});
	const whileWaiting = await cutover.refresh(late);
	context.beforeAtomic(null);
	const afterRefusal = await cutover.storedToken(late);
	const answer = await cutover.refresh(late);
	return {
		written,
		whileWaiting,
		afterRefusal,
		refreshed: await signedAndStored(context, cutover, { cli: late, answer }),
	};
}

const refreshTokenOf = (answer: CliAnswer): string =>
	z.object({ refresh_token: z.string() }).parse(answer.body).refresh_token;

/** Which organization an answer's verified access token names, and which one its login stores. */
async function signedAndStored(
	context: StorageCaseContext,
	cutover: Cutover,
	{ cli, answer }: { readonly cli: SeededCli; readonly answer: CliAnswer },
): Promise<{ readonly signed: string; readonly stored: string }> {
	const { organizationId, loginId } = await cutover.named(cli, answer);
	const [login] = await context
		.openDatabase()
		.select({ organizationId: personCliLogin.organizationId })
		.from(personCliLogin)
		.where(eq(personCliLogin.id, loginId));
	const nameOf = (id: string | undefined): string =>
		id === cli.organizationId ? 'approved' : id === undefined ? 'no login' : 'switched to';
	return { signed: nameOf(organizationId), stored: nameOf(login?.organizationId) };
}

interface LastReleaseToken {
	readonly id: string;
	readonly token: string;
}

/** The same Mac, now holding the token the last release rotated it to. */
const holding = (cli: SeededCli, { id, token }: LastReleaseToken): SeededCli => ({
	...cli,
	refreshRowId: id,
	refreshToken: token,
});

/** The last release's two writes. Its table has none of 0009's columns, so neither names them. */
async function rotateAsLastRelease(
	{ openDatabase, platform }: StorageCaseContext,
	usedId: string,
): Promise<LastReleaseToken> {
	const database = openDatabase();
	const rotatedAt = new Date(platform.clock.now());
	const [used] = await database
		.update(refreshTokenAt0008)
		.set({ revoked: rotatedAt, rotatedAt })
		.where(eq(refreshTokenAt0008.id, usedId))
		.returning();
	if (used === undefined) throw new Error('The last release had no token to rotate');
	const id = uuid7Schema.parse(platform.ids.nextId());
	const token = `last-release-${id}`;
	await database.insert(refreshTokenAt0008).values({
		...used,
		id,
		token: refreshTokenDigest(token),
		createdAt: rotatedAt,
		revoked: null,
		rotatedAt: null,
		rotationReplayResponse: null,
		rotationReplayExpiresAt: null,
	});
	return { id, token };
}
