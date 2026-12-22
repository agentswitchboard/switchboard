import {
	isActiveOrgKey,
	type VaultSqliteDatabaseV2,
} from '#tool-vault-core/org-key-lifecycle-store';
import {
	sealVaultEnvelopeV2,
	type VaultEnvelopeBindingV2,
} from '#tool-vault-core/vault-envelope-v2-crypto';
import {
	resolveActiveOrgKeyForWrite,
	type VaultStoreContext,
	type VaultWriterFailure,
} from '#tool-vault-core/vault-store-port';

interface TokenWrite<Result> {
	readonly nowMs: number;
	readonly binding: VaultEnvelopeBindingV2;
	readonly plaintext: Uint8Array<ArrayBuffer>;
	commit(database: VaultSqliteDatabaseV2, sealed: Uint8Array, generation: number): Result;
}

/** An exchange cannot be repeated. Retry only its local seal and commit after a rotation. */
export async function writeExchangedTokens<
	Result extends { readonly ok: true } | { readonly ok: false; readonly reason: string },
>(context: VaultStoreContext, write: TokenWrite<Result>): Promise<Result | VaultWriterFailure> {
	const attempt = async (): Promise<Result | VaultWriterFailure> => {
		const active = await resolveActiveOrgKeyForWrite(context, write.nowMs);
		if (!active.ok) return active;
		const sealed = await sealVaultEnvelopeV2({
			orgKey: active.key,
			binding: write.binding,
			plaintext: write.plaintext,
		});
		return context.transactions.runInTransaction((database): Result | VaultWriterFailure => {
			if (!isActiveOrgKey(database, active.key)) return { ok: false, reason: 'stale_writer' };
			return write.commit(database, sealed, active.key.orgKeyGeneration);
		});
	};
	try {
		const first = await attempt();
		return !first.ok && first.reason === 'stale_writer' ? await attempt() : first;
	} finally {
		write.plaintext.fill(0);
	}
}
