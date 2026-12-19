import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
	createOrgVaultSession,
	isCanonicalUuidV7,
	LocalKeyRingRootWrapper,
	parseRootKekRing,
	vaultEnvironmentSchema,
	type OrgVaultAccess,
	type OrgVaultSession,
	type RootKekRing,
} from '@agent-collaboration/tool-vault-core';
import {
	openNodeVaultSqliteDatabase,
	type NodeVaultSqliteDatabase,
} from '@agent-collaboration/tool-vault-core/node-sqlite';

/**
 * The Node Vault: one isolated `better-sqlite3` database per organization under one private
 * directory (`<org_id>.sqlite`). Each session resolves its own organization keys on demand.
 * An authenticated org id must be a canonical UUIDv7 before it becomes a file name.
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
	readonly rootKeyRing: RootKekRing;
	readonly vaultEnvironment: string;
}): NodeOrgVaultDirectory {
	const { rootKeyRing } = props;
	const vaultEnvironment = vaultEnvironmentSchema.parse(props.vaultEnvironment);
	const rootWrapper = new LocalKeyRingRootWrapper(rootKeyRing);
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
			rootKeyRing,
			rootWrapper,
			vaultEnvironment,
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
				return await session.unlockForArmedDispatch(target);
			},
			recordDispatchAudit: async (orgId, record) => {
				const session = sessionFor(orgId);
				if (session === null) return 'invalid_identifier';
				return await session.recordDispatchAudit(record);
			},
		},
		close: () => {
			for (const { database } of opened.values()) database.close();
			opened.clear();
		},
	};
}

/** Validate the private root key file without including its contents in diagnostics. */
export async function readVaultRootKeyRingFile(filePath: string): Promise<string> {
	const text = await readFile(filePath, 'utf8');
	const parsed = parseRootKekRing(text);
	if (!parsed.ok) {
		throw new Error(`Vault root key ring file is not usable: ${parsed.reason}`);
	}
	return text;
}
