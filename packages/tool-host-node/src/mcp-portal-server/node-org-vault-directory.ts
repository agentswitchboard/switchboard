import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
	createOrgVaultSession,
	isCanonicalUuidV7,
	parseVaultKekRing,
	type OrgVaultAccess,
	type OrgVaultSession,
	type VaultKekRing,
} from '@agent-collaboration/tool-vault-core';
import {
	openNodeVaultSqliteDatabase,
	type NodeVaultSqliteDatabase,
} from '@agent-collaboration/tool-vault-core/node-sqlite';

/**
 * The Node Vault: one isolated `better-sqlite3` database per organization under one private
 * directory (`<org_id>.sqlite`), each served through the same boot gate OrgVaultDO uses. The
 * org id always comes from an authenticated poll capability and must be a canonical UUIDv7
 * before it becomes a file name.
 */
export interface NodeOrgVaultDirectory {
	readonly access: OrgVaultAccess;
	/** The org's Vault session (opened on first use); `null` for a non-UUIDv7 org id. */
	sessionFor(orgId: string): OrgVaultSession | null;
	close(): void;
}

/** Where one org's Vault database lives; the org id must be a canonical UUIDv7. */
export function nodeOrgVaultFilePath(directory: string, orgId: string): string {
	if (!isCanonicalUuidV7(orgId)) {
		throw new Error('org id must be a canonical lowercase UUIDv7');
	}
	return path.join(directory, `${orgId}.sqlite`);
}

export function openNodeOrgVaultDirectory(props: {
	readonly directory: string;
	readonly keyRing: VaultKekRing;
	readonly nowMs: () => number;
}): NodeOrgVaultDirectory {
	const opened = new Map<
		string,
		{ readonly database: NodeVaultSqliteDatabase; readonly session: OrgVaultSession }
	>();
	const sessionFor = (orgId: string): OrgVaultSession | null => {
		if (!isCanonicalUuidV7(orgId)) return null;
		const existing = opened.get(orgId);
		if (existing !== undefined) return existing.session;
		const database = openNodeVaultSqliteDatabase({
			filePath: nodeOrgVaultFilePath(props.directory, orgId),
		});
		const session = createOrgVaultSession({
			orgId,
			keyRing: props.keyRing,
			transactions: database.transactions,
		});
		opened.set(orgId, { database, session });
		return session;
	};
	return {
		sessionFor,
		access: {
			unlockForArmedDispatch: async (orgId, target) => {
				const session = sessionFor(orgId);
				if (session === null) return { ok: false, reason: 'invalid_identifier' };
				return await session.unlockForArmedDispatch(target, props.nowMs());
			},
			recordDispatchAudit: async (orgId, record) => {
				const session = sessionFor(orgId);
				if (session === null) return 'invalid_identifier';
				return await session.recordDispatchAudit(record, props.nowMs());
			},
		},
		close: () => {
			for (const { database } of opened.values()) database.close();
			opened.clear();
		},
	};
}

/**
 * Reads the `MCP_VAULT_KEKS` key ring JSON from a private keyfile and checks it parses; the
 * error names the problem, never key bytes.
 */
export async function readVaultKekRingFile(filePath: string): Promise<string> {
	const text = await readFile(filePath, 'utf8');
	const parsed = parseVaultKekRing(text);
	if (!parsed.ok) {
		throw new Error(`Vault key ring file is not usable: ${parsed.reason}`);
	}
	return text;
}
