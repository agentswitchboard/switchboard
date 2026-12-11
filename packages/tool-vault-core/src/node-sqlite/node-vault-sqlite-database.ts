import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';

import {
	VAULT_SQLITE_DDL_STATEMENTS,
	vaultSqliteSchema,
} from '#tool-vault-core/vault-sqlite-schema';
import type { VaultSqliteTransactionPort } from '#tool-vault-core/vault-store-port';

/**
 * Node Vault SQLite for `tool-host-node` self-hosted and CI parity: one isolated
 * `better-sqlite3` database per organization, bootstrapped from the clean-start DDL, exposing
 * the same synchronous transaction port OrgVaultDO provides on Cloudflare.
 */
export interface NodeVaultSqliteDatabase {
	readonly transactions: VaultSqliteTransactionPort;
	close(): void;
}

export interface OpenNodeVaultSqliteDatabaseProps {
	/** A file path, or `':memory:'` for a private in-process database. */
	readonly filePath: string;
}

export function openNodeVaultSqliteDatabase(
	props: OpenNodeVaultSqliteDatabaseProps,
): NodeVaultSqliteDatabase {
	const connection = new Database(props.filePath);
	connection.pragma('journal_mode = WAL');
	connection.pragma('busy_timeout = 5000');
	for (const statement of VAULT_SQLITE_DDL_STATEMENTS) {
		connection.exec(statement);
	}
	const database = drizzle(connection, { schema: vaultSqliteSchema });
	return {
		transactions: {
			runInTransaction: (work) => connection.transaction(() => work(database)).immediate(),
		},
		close: () => {
			connection.close();
		},
	};
}
