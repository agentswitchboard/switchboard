import {
	and,
	eq,
	exists,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	ne,
	or,
	sql,
	type SQL,
} from 'drizzle-orm';
import { z } from 'zod';

import {
	uuid7Schema,
	type AtomicRunner,
	type AtomicStatement,
} from '#sign-in-core/contracts/sign-in-platform';
import {
	newPersonCliLoginSelection,
	type NewPersonCliLogin,
} from '#sign-in-core/refresh-chains/person-cli-login-creation';
import type { RefreshChainTokenState } from '#sign-in-core/refresh-chains/refresh-chain-machine';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import {
	oauthAccessToken,
	oauthRefreshToken,
	personCliLogin,
} from '#sign-in-core/storage/sign-in-schema';

export type RefreshTokenRow = typeof oauthRefreshToken.$inferSelect;
export interface RefreshChainStorePort {
	readonly openDatabase: SignInDatabaseFactory;
	readonly platform: { readonly runAtomically: AtomicRunner };
}

const machineReplayFields = {
	successorId: uuid7Schema,
	refreshToken: z.string().min(1),
	organizationId: uuid7Schema,
	enrollmentId: uuid7Schema,
} as const;
const refreshReplayEnvelopeSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('machine'), chainId: uuid7Schema, ...machineReplayFields }),
	z.strictObject({
		kind: z.literal('person-cli'),
		chainId: uuid7Schema,
		successorId: uuid7Schema,
		refreshToken: z.string().min(1),
		organizationId: uuid7Schema,
		dpopJkt: z.string().min(1),
	}),
]);
export type RefreshReplayEnvelope = z.infer<typeof refreshReplayEnvelopeSchema>;
/** Rotations committed before 0009 stored the machine record without a kind or a chain. */
const legacyMachineReplayEnvelopeSchema = z
	.strictObject(machineReplayFields)
	.transform((legacy): RefreshReplayEnvelope => ({
		kind: 'machine',
		chainId: legacy.enrollmentId,
		...legacy,
	}));
const storedReplayEnvelopeSchema = z.union([
	refreshReplayEnvelopeSchema,
	legacyMachineReplayEnvelopeSchema,
]);

/** The text a rotation seals and stores; `readActiveSuccessorReplay` reads it back. */
export function serializeRefreshReplay(envelope: RefreshReplayEnvelope): string {
	return JSON.stringify(refreshReplayEnvelopeSchema.parse(envelope));
}

export async function readRefreshToken(
	openDatabase: SignInDatabaseFactory,
	credential: { readonly id: string } | { readonly token: string },
): Promise<RefreshTokenRow | null> {
	const [refresh] = await openDatabase()
		.select()
		.from(oauthRefreshToken)
		.where(
			'id' in credential
				? eq(oauthRefreshToken.id, credential.id)
				: eq(oauthRefreshToken.token, credential.token),
		)
		.limit(1);
	return refresh ?? null;
}

/** Who a replay record must have been written for. */
export type RefreshReplayHolder =
	| { readonly kind: 'machine'; readonly organizationId: string; readonly enrollmentId: string }
	| { readonly kind: 'person-cli'; readonly dpopJkt: string };
export type ActiveSuccessorReplay =
	| {
			readonly kind: 'active-successor';
			readonly refreshToken: string;
			readonly successor: RefreshTokenRow;
			readonly chainId: string;
	  }
	| { readonly kind: 'key-mismatch' }
	| { readonly kind: 'late-reuse' };

/**
 * The successor a rotated token may still hand out: unused and unexpired, however long ago the
 * rotation was. A record that cannot be decrypted or parsed throws: that is a fault in this
 * service, never evidence against the holder.
 */
export async function readActiveSuccessorReplay(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly decryptReplay: (stored: string) => Promise<string>;
	readonly predecessor: RefreshTokenRow;
	readonly holder: RefreshReplayHolder;
	readonly nowMs: number;
}): Promise<ActiveSuccessorReplay> {
	const { predecessor, holder } = props;
	if (predecessor.rotatedAt === null || predecessor.rotationReplayResponse === null)
		return { kind: 'late-reuse' };
	const decoded: unknown = JSON.parse(
		await props.decryptReplay(predecessor.rotationReplayResponse),
	);
	const envelope = storedReplayEnvelopeSchema.parse(decoded);
	if (holder.kind === 'machine') {
		if (
			envelope.kind !== 'machine' ||
			envelope.organizationId !== holder.organizationId ||
			envelope.enrollmentId !== holder.enrollmentId
		)
			throw new Error('Machine refresh replay record names another enrollment');
	} else {
		if (envelope.kind !== 'person-cli')
			throw new Error('Person CLI refresh replay record has another kind');
		if (envelope.chainId !== predecessor.chainId || envelope.dpopJkt !== holder.dpopJkt)
			return { kind: 'key-mismatch' };
	}
	const successor = await readRefreshToken(props.openDatabase, { id: envelope.successorId });
	return successor !== null &&
		successor.clientId === predecessor.clientId &&
		successor.userId === predecessor.userId &&
		(holder.kind === 'machine' || successor.chainId === predecessor.chainId) &&
		successor.revoked === null &&
		successor.expiresAt.getTime() > props.nowMs
		? {
				kind: 'active-successor',
				refreshToken: envelope.refreshToken,
				successor,
				chainId: envelope.chainId,
			}
		: { kind: 'late-reuse' };
}

/** The decider's view of a rotated token whose replay record was read. */
export function replayedTokenState(
	replay: ActiveSuccessorReplay,
	predecessor: RefreshTokenRow,
): RefreshChainTokenState {
	if (replay.kind === 'active-successor')
		return {
			kind: 'rotated-pending-successor',
			keyMatches: true,
			chainId: replay.chainId,
			successorExpiresAtMs: replay.successor.expiresAt.getTime(),
		};
	return replay.kind === 'key-mismatch' &&
		predecessor.chainId !== null &&
		predecessor.rotationReplayExpiresAt !== null
		? {
				kind: 'rotated-pending-successor',
				keyMatches: false,
				chainId: predecessor.chainId,
				successorExpiresAtMs: predecessor.rotationReplayExpiresAt.getTime(),
			}
		: { kind: 'rotated-late-reuse', chainId: predecessor.chainId };
}

function livePersonCliLogin(
	openDatabase: SignInDatabaseFactory,
	chainId: string,
	snapshotAtMs: number,
): SQL {
	return exists(
		openDatabase()
			.select({ id: personCliLogin.id })
			.from(personCliLogin)
			.where(
				and(
					eq(personCliLogin.id, chainId),
					isNull(personCliLogin.revokedAt),
					gt(personCliLogin.expiresAt, new Date(snapshotAtMs)),
				),
			),
	);
}

/** Which chain a rotation continues, and what must still hold for it when it commits. */
export type RotatedRefreshChain =
	| { readonly kind: 'machine'; readonly chainId: string }
	| { readonly kind: 'person-cli'; readonly chainId: string; readonly snapshotAtMs: number }
	/** A row from before 0009 that no login owns: this rotation creates its login. */
	| { readonly kind: 'person-cli-adoption'; readonly login: NewPersonCliLogin };
export type RefreshChainWrite = 'committed' | 'lost-race' | 'failed';

/**
 * Retires the predecessor and stores its successor in one batch. Exactly one of any number of
 * competing rotations retires the row; the others change nothing and see `lost-race`.
 */
export async function commitAtomicRefreshRotation(
	props: RefreshChainStorePort & {
		readonly chain: RotatedRefreshChain;
		readonly predecessorId: string;
		readonly successorId: string;
		readonly successorDigest: string;
		readonly encryptedReplay: string;
		readonly createdAtMs: number;
		readonly rotatedAtMs: number;
		readonly successorExpiresAtMs: number;
	},
): Promise<RefreshChainWrite> {
	const { chain, openDatabase } = props;
	const database = openDatabase();
	const chainId = chain.kind === 'person-cli-adoption' ? chain.login.id : chain.chainId;
	const rotatedAt = new Date(props.rotatedAtMs);
	const successorExpiresAt = new Date(props.successorExpiresAtMs);
	const retired = database
		.update(oauthRefreshToken)
		.set({
			revoked: rotatedAt,
			rotatedAt,
			rotationReplayResponse: props.encryptedReplay,
			rotationReplayExpiresAt: successorExpiresAt,
			chainId,
			legacyAdoptionState: null,
		})
		.where(
			and(
				eq(oauthRefreshToken.id, props.predecessorId),
				isNull(oauthRefreshToken.revoked),
				// Another adoption may have given the row its login since it was read. A row the login
				// adoption has yet to look at may have a certain organization, so it is refused too.
				chain.kind === 'person-cli-adoption'
					? and(
							isNull(oauthRefreshToken.chainId),
							or(
								isNull(oauthRefreshToken.legacyAdoptionState),
								ne(oauthRefreshToken.legacyAdoptionState, 'pending'),
							),
						)
					: undefined,
				chain.kind === 'person-cli' ? eq(oauthRefreshToken.chainId, chainId) : undefined,
				chain.kind === 'person-cli'
					? livePersonCliLogin(openDatabase, chainId, chain.snapshotAtMs)
					: undefined,
			),
		)
		.returning({ id: oauthRefreshToken.id });
	// The encrypted replay distinguishes this writer even when competing requests share a clock tick.
	const retiredByThisWriter = and(
		eq(oauthRefreshToken.id, props.predecessorId),
		eq(oauthRefreshToken.rotatedAt, rotatedAt),
		eq(oauthRefreshToken.rotationReplayResponse, props.encryptedReplay),
	);
	const adoption: readonly AtomicStatement[] =
		chain.kind === 'person-cli-adoption'
			? [
					database
						.insert(personCliLogin)
						.select(
							database
								.select(newPersonCliLoginSelection(chain.login))
								.from(oauthRefreshToken)
								.where(retiredByThisWriter),
						)
						.returning({ id: personCliLogin.id }),
				]
			: [];
	const successor = database
		.insert(oauthRefreshToken)
		.select(
			database
				.select({
					id: sql<string>`${props.successorId}`.as('id'),
					token: sql<string>`${props.successorDigest}`.as('token'),
					clientId: oauthRefreshToken.clientId,
					// A person's CLI chain stops depending on the browser session that approved it.
					sessionId:
						chain.kind === 'machine'
							? oauthRefreshToken.sessionId
							: sql<string | null>`null`.as('sessionId'),
					userId: oauthRefreshToken.userId,
					referenceId: oauthRefreshToken.referenceId,
					authorizationCodeId: oauthRefreshToken.authorizationCodeId,
					resources: oauthRefreshToken.resources,
					requestedUserInfoClaims: oauthRefreshToken.requestedUserInfoClaims,
					expiresAt: sql<number>`${props.successorExpiresAtMs}`.as('expiresAt'),
					createdAt: sql<number>`${props.createdAtMs}`.as('createdAt'),
					revoked: sql`null`.as('revoked'),
					rotatedAt: sql`null`.as('rotatedAt'),
					rotationReplayResponse: sql`null`.as('rotationReplayResponse'),
					rotationReplayExpiresAt: sql`null`.as('rotationReplayExpiresAt'),
					authTime: oauthRefreshToken.authTime,
					confirmation: oauthRefreshToken.confirmation,
					scopes: oauthRefreshToken.scopes,
					chainId: sql<string>`${chainId}`.as('chain_id'),
					legacyAdoptionState: sql<null>`null`.as('legacy_adoption_state'),
				})
				.from(oauthRefreshToken)
				.where(retiredByThisWriter),
		)
		.returning({ id: oauthRefreshToken.id });
	const successorStored = exists(
		database
			.select({ id: sql`1` })
			.from(sql`${oauthRefreshToken} as successor`)
			.where(sql`successor.id = ${props.successorId}`),
	);
	const extended: readonly AtomicStatement[] =
		chain.kind === 'person-cli'
			? [
					database
						.update(personCliLogin)
						.set({
							expiresAt: laterOf(personCliLogin.expiresAt, props.successorExpiresAtMs),
							updatedAt: rotatedAt,
						})
						.where(
							and(
								eq(personCliLogin.id, chainId),
								isNull(personCliLogin.revokedAt),
								successorStored,
							),
						)
						.returning({ id: personCliLogin.id }),
				]
			: [];
	// The predecessor's own use proves its record was received, so older records are spent.
	const scrubbed = database
		.update(oauthRefreshToken)
		.set({ rotationReplayResponse: null, rotationReplayExpiresAt: null })
		.where(
			and(
				eq(oauthRefreshToken.chainId, chainId),
				ne(oauthRefreshToken.id, props.predecessorId),
				isNotNull(oauthRefreshToken.rotationReplayResponse),
				successorStored,
			),
		)
		.returning({ id: oauthRefreshToken.id });
	const result = await props.platform.runAtomically([
		retired,
		...adoption,
		successor,
		...extended,
		scrubbed,
	]);
	if (result.kind === 'failed') return 'failed';
	const required = result.rows.slice(0, -1);
	if (required.every((rows) => rows.length === 1)) return 'committed';
	if (required.every((rows) => rows.length === 0)) return 'lost-race';
	return 'failed';
}

function laterOf(
	column: typeof personCliLogin.expiresAt | typeof oauthRefreshToken.expiresAt,
	newExpiresAtMs: number,
): SQL {
	return sql`case when ${column} > ${newExpiresAtMs} then ${column} else ${newExpiresAtMs} end`;
}

/**
 * Moves the unused successor's expiry forward after a replay, never back. A person's successor
 * and login move together or not at all: the login's update holds only while the successor is
 * still unused and already carries the new expiry.
 */
export async function slideReplayedSuccessor(
	props: RefreshChainStorePort & {
		readonly chain:
			| { readonly kind: 'machine' }
			| { readonly kind: 'person-cli'; readonly chainId: string; readonly snapshotAtMs: number };
		readonly successorId: string;
		readonly newExpiresAtMs: number;
		readonly nowMs: number;
	},
): Promise<RefreshChainWrite> {
	const { chain, openDatabase } = props;
	const database = openDatabase();
	const liveAt = new Date(chain.kind === 'person-cli' ? chain.snapshotAtMs : props.nowMs);
	const successor = database
		.update(oauthRefreshToken)
		.set({ expiresAt: laterOf(oauthRefreshToken.expiresAt, props.newExpiresAtMs) })
		.where(
			and(
				eq(oauthRefreshToken.id, props.successorId),
				isNull(oauthRefreshToken.revoked),
				gt(oauthRefreshToken.expiresAt, liveAt),
				chain.kind === 'person-cli' ? eq(oauthRefreshToken.chainId, chain.chainId) : undefined,
				chain.kind === 'person-cli'
					? livePersonCliLogin(openDatabase, chain.chainId, chain.snapshotAtMs)
					: undefined,
			),
		)
		.returning({ id: oauthRefreshToken.id });
	const login: readonly AtomicStatement[] =
		chain.kind === 'person-cli'
			? [
					database
						.update(personCliLogin)
						.set({
							expiresAt: laterOf(personCliLogin.expiresAt, props.newExpiresAtMs),
							updatedAt: new Date(props.nowMs),
						})
						.where(
							and(
								eq(personCliLogin.id, chain.chainId),
								isNull(personCliLogin.revokedAt),
								gt(personCliLogin.expiresAt, liveAt),
								exists(
									database
										.select({ id: oauthRefreshToken.id })
										.from(oauthRefreshToken)
										.where(
											and(
												eq(oauthRefreshToken.id, props.successorId),
												eq(oauthRefreshToken.chainId, chain.chainId),
												isNull(oauthRefreshToken.revoked),
												gte(oauthRefreshToken.expiresAt, new Date(props.newExpiresAtMs)),
											),
										),
								),
							),
						)
						.returning({ id: personCliLogin.id }),
				]
			: [];
	const result = await props.platform.runAtomically([successor, ...login]);
	if (result.kind === 'failed') return 'failed';
	return result.rows.every((rows) => rows.length === 1) ? 'committed' : 'lost-race';
}

/**
 * Ends one chain and nothing else of that person's: their other machines keep their own logins.
 * Throws when the store cannot commit, so a refusal is never reported for a chain still alive.
 */
export async function revokeRefreshChain(
	props: RefreshChainStorePort & {
		readonly chain:
			| { readonly kind: 'machine'; readonly enrollmentId: string; readonly userId: string }
			| {
					readonly kind: 'person-cli';
					readonly rowId: string;
					readonly chainId: string | null;
					readonly nowMs: number;
			  };
	},
): Promise<void> {
	const { chain } = props;
	if (chain.kind === 'machine') {
		await deleteRefreshTokens(
			props,
			and(
				eq(oauthRefreshToken.clientId, chain.enrollmentId),
				eq(oauthRefreshToken.userId, chain.userId),
			),
		);
		return;
	}
	if (chain.chainId !== null) {
		await revokePersonCliLogin(props, chain.chainId, chain.nowMs);
		return;
	}
	const deleted = await deleteRefreshTokens(
		props,
		and(eq(oauthRefreshToken.id, chain.rowId), isNull(oauthRefreshToken.chainId)),
	);
	if (deleted > 0) return;
	// A concurrent refresh may have adopted the row since it was read; then its login must end.
	const adopted = await readRefreshToken(props.openDatabase, { id: chain.rowId });
	if (adopted !== null && adopted.chainId !== null)
		await revokePersonCliLogin(props, adopted.chainId, chain.nowMs);
}

async function revokePersonCliLogin(
	props: RefreshChainStorePort,
	chainId: string,
	nowMs: number,
): Promise<void> {
	const now = new Date(nowMs);
	await deleteRefreshTokens(props, eq(oauthRefreshToken.chainId, chainId), [
		props
			.openDatabase()
			.update(personCliLogin)
			.set({ revokedAt: now, updatedAt: now })
			.where(and(eq(personCliLogin.id, chainId), isNull(personCliLogin.revokedAt)))
			.returning({ id: personCliLogin.id }),
	]);
}

/** Deletes the matched refresh tokens and their access tokens with `alongside`, in one batch. */
async function deleteRefreshTokens(
	props: RefreshChainStorePort,
	matched: SQL | undefined,
	alongside: readonly AtomicStatement[] = [],
): Promise<number> {
	const database = props.openDatabase();
	const result = await props.platform.runAtomically([
		database
			.delete(oauthAccessToken)
			.where(
				inArray(
					oauthAccessToken.refreshId,
					database.select({ id: oauthRefreshToken.id }).from(oauthRefreshToken).where(matched),
				),
			)
			.returning({ id: oauthAccessToken.id }),
		database.delete(oauthRefreshToken).where(matched).returning({ id: oauthRefreshToken.id }),
		...alongside,
	]);
	if (result.kind === 'failed') throw new Error('Refresh chain revocation failed');
	return result.rows[1]?.length ?? 0;
}
