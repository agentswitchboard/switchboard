import { oauthRefreshToken, session, uuid7Schema } from '@agent-collaboration/sign-in-core';
import { asc, eq, inArray } from 'drizzle-orm';

import {
	openCutover,
	signOutBrowser,
} from '#sign-in-test-support/refresh-chains/person-cli-cutover-cases';
import {
	cliUpgradeAtMs,
	refreshTokenAt0008,
	refreshTokenDigest,
	type CliUpgradeSeed,
} from '#sign-in-test-support/refresh-chains/person-cli-upgrade-seed';
import type { StorageCaseContext } from '#sign-in-test-support/storage-cases/storage-case-context';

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
	const successor = {
		...soleOrganization,
		refreshRowId: personSuccessor.id,
		refreshToken: personSuccessor.token,
	};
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

/** The last release's two writes. Its table has none of 0009's columns, so neither names them. */
async function rotateAsLastRelease(
	{ openDatabase, platform }: StorageCaseContext,
	usedId: string,
): Promise<{ readonly id: string; readonly token: string }> {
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
