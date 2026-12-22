import { and, asc, eq, gt, isNull, isNotNull, lt, or } from 'drizzle-orm';

import {
	resolveStoredOrgKey,
	isActiveOrgKey,
	type OrgKeyStoreContext,
	type VaultSqliteDatabaseV2,
} from '#tool-vault-core/org-key-lifecycle-store';
import type { OrgKeyResolveResult, ResolvedOrgKey } from '#tool-vault-core/org-key-resolver';
import { rewrapVaultEnvelopeV2 } from '#tool-vault-core/vault-envelope-v2-crypto';
import {
	vaultCredentialsV2 as credentials,
	vaultOAuthClientsV2 as clients,
	vaultOAuthCeremoniesV2 as ceremonies,
	orgEncryptionKeys,
} from '#tool-vault-core/vault-sqlite-v2-schema';

type SweepRow =
	| { table: 'credentials'; row: typeof credentials.$inferSelect }
	| { table: 'oauthClients'; row: typeof clients.$inferSelect }
	| { table: 'ceremonies'; row: typeof ceremonies.$inferSelect };
export type OrgKeySweepTable = SweepRow['table'];
export interface OrgKeySweepCursor {
	readonly table: OrgKeySweepTable;
	readonly afterRowId: string;
}

function cursorAfter(target: SweepRow): OrgKeySweepCursor {
	switch (target.table) {
		case 'credentials':
			return { table: target.table, afterRowId: target.row.accountId };
		case 'oauthClients':
			return { table: target.table, afterRowId: target.row.clientConfigId };
		case 'ceremonies':
			return { table: target.table, afterRowId: target.row.ceremonyId };
		default: {
			target satisfies never;
			throw new Error('Unknown envelope table');
		}
	}
}

function selectBatch(
	database: VaultSqliteDatabaseV2,
	active: number,
	page: { readonly limit: number; readonly cursor?: OrgKeySweepCursor | undefined },
): SweepRow[] {
	const { cursor, limit } = page;
	const batch: SweepRow[] = [];
	if (!cursor || cursor.table === 'credentials') {
		for (const row of database
			.select()
			.from(credentials)
			.where(
				and(
					isNotNull(credentials.sealedCredentialEnv),
					lt(credentials.kekGeneration, active),
					cursor ? gt(credentials.accountId, cursor.afterRowId) : undefined,
				),
			)
			.orderBy(asc(credentials.accountId))
			.limit(limit)
			.all())
			batch.push({ table: 'credentials', row });
		if (batch.length === limit) return batch;
	}
	if (cursor?.table !== 'ceremonies') {
		for (const row of database
			.select()
			.from(clients)
			.where(
				and(
					isNotNull(clients.sealedClientSecretEnv),
					lt(clients.kekGeneration, active),
					cursor?.table === 'oauthClients'
						? gt(clients.clientConfigId, cursor.afterRowId)
						: undefined,
				),
			)
			.orderBy(asc(clients.clientConfigId))
			.limit(limit - batch.length)
			.all())
			batch.push({ table: 'oauthClients', row });
		if (batch.length === limit) return batch;
	}
	for (const row of database
		.select()
		.from(ceremonies)
		.where(
			and(
				or(
					lt(ceremonies.pkceKekGeneration, active),
					and(isNotNull(ceremonies.sealedResultEnv), lt(ceremonies.resultKekGeneration, active)),
				),
				cursor?.table === 'ceremonies' ? gt(ceremonies.ceremonyId, cursor.afterRowId) : undefined,
			),
		)
		.orderBy(asc(ceremonies.ceremonyId))
		.limit(limit - batch.length)
		.all())
		batch.push({ table: 'ceremonies', row });
	return batch;
}

type CommitRow = () => boolean;
type Rewrap = (rowId: string, generation: number, bytes: Uint8Array) => Promise<Uint8Array | null>;

/** A callback can stage or consume a result during crypto. Compare both original envelopes
 * together so the sweep cannot resurrect a discarded result or erase a new one. */
async function prepareRow(
	target: SweepRow,
	rewrap: Rewrap,
	props: { database: VaultSqliteDatabaseV2; generation: number },
): Promise<CommitRow | null> {
	const { database, generation } = props;
	switch (target.table) {
		case 'credentials': {
			const {
				accountId,
				kekGeneration,
				sealedCredentialEnv,
				accountGeneration,
				credentialVersion,
			} = target.row;
			if (kekGeneration === null || sealedCredentialEnv === null) return null;
			const next = await rewrap(accountId, kekGeneration, sealedCredentialEnv);
			if (!next) return null;
			return () =>
				database
					.update(credentials)
					.set({ kekGeneration: generation, sealedCredentialEnv: next })
					.where(
						and(
							eq(credentials.accountId, accountId),
							eq(credentials.accountGeneration, accountGeneration),
							eq(credentials.credentialVersion, credentialVersion),
							eq(credentials.kekGeneration, kekGeneration),
							eq(credentials.sealedCredentialEnv, sealedCredentialEnv),
						),
					)
					.returning({ id: credentials.accountId })
					.get() !== undefined;
		}
		case 'oauthClients': {
			const { clientConfigId, kekGeneration, sealedClientSecretEnv } = target.row;
			if (kekGeneration === null || sealedClientSecretEnv === null) return null;
			const next = await rewrap(clientConfigId, kekGeneration, sealedClientSecretEnv);
			if (!next) return null;
			return () =>
				database
					.update(clients)
					.set({ kekGeneration: generation, sealedClientSecretEnv: next })
					.where(
						and(
							eq(clients.clientConfigId, clientConfigId),
							eq(clients.kekGeneration, kekGeneration),
							eq(clients.sealedClientSecretEnv, sealedClientSecretEnv),
						),
					)
					.returning({ id: clients.clientConfigId })
					.get() !== undefined;
		}
		case 'ceremonies': {
			const {
				ceremonyId,
				accountId,
				sealedPkceVerifierEnv,
				sealedResultEnv,
				pkceKekGeneration,
				resultKekGeneration,
				targetGeneration,
			} = target.row;
			if (
				(sealedResultEnv === null) !== (resultKekGeneration === null) ||
				pkceKekGeneration > generation ||
				(resultKekGeneration !== null && resultKekGeneration > generation)
			)
				return null;
			const [pkce, result] = await Promise.all([
				pkceKekGeneration < generation
					? rewrap(ceremonyId, pkceKekGeneration, sealedPkceVerifierEnv)
					: sealedPkceVerifierEnv,
				sealedResultEnv !== null && resultKekGeneration !== null && resultKekGeneration < generation
					? rewrap(accountId, resultKekGeneration, sealedResultEnv)
					: sealedResultEnv,
			]);
			if (!pkce || (sealedResultEnv !== null && !result)) return null;
			return () =>
				database
					.update(ceremonies)
					.set({
						sealedPkceVerifierEnv: pkce,
						pkceKekGeneration: generation,
						sealedResultEnv: result,
						resultKekGeneration: result === null ? null : generation,
					})
					.where(
						and(
							eq(ceremonies.ceremonyId, ceremonyId),
							eq(ceremonies.accountId, accountId),
							eq(ceremonies.targetGeneration, targetGeneration),
							eq(ceremonies.sealedPkceVerifierEnv, sealedPkceVerifierEnv),
							eq(ceremonies.pkceKekGeneration, pkceKekGeneration),
							sealedResultEnv === null
								? isNull(ceremonies.sealedResultEnv)
								: eq(ceremonies.sealedResultEnv, sealedResultEnv),
							resultKekGeneration === null
								? isNull(ceremonies.resultKekGeneration)
								: eq(ceremonies.resultKekGeneration, resultKekGeneration),
						),
					)
					.returning({ id: ceremonies.ceremonyId })
					.get() !== undefined;
		}
		default: {
			target satisfies never;
			throw new Error('Unknown envelope table');
		}
	}
}

function batchRewrapper(context: OrgKeyStoreContext, targetKey: ResolvedOrgKey): Rewrap {
	const sources = new Map<number, Promise<OrgKeyResolveResult>>();
	return async (rowId, generation, envelopeBytes) => {
		const pending = sources.get(generation) ?? resolveStoredOrgKey(context, generation);
		sources.set(generation, pending);
		const source = await pending;
		if (!source.ok) return null;
		const result = await rewrapVaultEnvelopeV2({
			sourceKey: source.key,
			targetKey,
			binding: { orgId: context.orgId, vaultEnvironment: context.vaultEnvironment, rowId },
			envelopeBytes,
		});
		return result.ok ? result.envelopeBytes : null;
	};
}
export type OrgKeySweepResult =
	| Extract<OrgKeyResolveResult, { ok: false }>
	| { ok: false; reason: 'invalid_batch_size' | 'uninitialized' }
	| {
			ok: true;
			completed: boolean;
			readonly nextCursor: OrgKeySweepCursor | null;
			rewrapped: number;
			unreadableRows: number;
			changedRows: number;
	  };

export async function sweepOrgKeyRewrap(
	context: OrgKeyStoreContext & { readonly batchSize: number; readonly cursor?: OrgKeySweepCursor },
): Promise<OrgKeySweepResult> {
	const { database, batchSize } = context;
	if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500)
		return { ok: false, reason: 'invalid_batch_size' };
	const active = database
		.select({ generation: orgEncryptionKeys.orgKeyGeneration })
		.from(orgEncryptionKeys)
		.where(eq(orgEncryptionKeys.keyState, 'active'))
		.get();
	if (!active) return { ok: false, reason: 'uninitialized' };
	const { generation } = active;
	const target = await resolveStoredOrgKey(context, generation);
	if (!target.ok) return target;
	const batch = selectBatch(database, generation, { limit: batchSize, cursor: context.cursor });
	const rewrap = batchRewrapper(context, target.key);
	const writes = await Promise.all(
		batch.map((row) => prepareRow(row, rewrap, { database, generation })),
	);
	return context.transactionSync((): OrgKeySweepResult => {
		if (!isActiveOrgKey(database, target.key)) return { ok: false, reason: 'stale_writer' };
		let rewrapped = 0;
		let unreadableRows = 0;
		let changedRows = 0;
		for (const commit of writes) {
			if (!commit) unreadableRows += 1;
			else if (commit()) rewrapped += 1;
			else changedRows += 1;
		}
		const last = batch.at(-1);
		const cursor = last && batch.length === batchSize ? cursorAfter(last) : null;
		// A page can end even while unreadable rows behind the cursor block retirement.
		const completed = selectBatch(database, generation, { limit: 1 }).length === 0;
		return {
			ok: true,
			rewrapped,
			unreadableRows,
			changedRows,
			completed,
			nextCursor:
				!completed && cursor && selectBatch(database, generation, { limit: 1, cursor }).length > 0
					? cursor
					: null,
		};
	});
}
