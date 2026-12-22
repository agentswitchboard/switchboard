import {
	ensureActiveOrgKeyForWrite,
	resolveStoredOrgKey,
	type OrgKeyStoreContext,
	type VaultSqliteDatabaseV2,
} from '#tool-vault-core/org-key-lifecycle-store';
import type { OrgKeyResolver, OrgKeyResolveResult } from '#tool-vault-core/org-key-resolver';
import type { RootKekRing } from '#tool-vault-core/root-kek-ring';
import {
	openVaultEnvelopeV2,
	parseVaultEnvelopeV2,
	type UnsupportedEnvelopeVersion,
	type VaultEnvelopeBindingV2,
} from '#tool-vault-core/vault-envelope-v2-crypto';
import type { RootKeyWrapperPort } from '#tool-vault-core/vault-root-wrapper-port';

export interface VaultSqliteTransactionPort {
	/** Adapters pass this same per-org connection to every transaction to preserve resolver scope. */
	readonly database: VaultSqliteDatabaseV2;
	/** Throwing rolls back the transaction. */
	runInTransaction<Result>(work: (database: VaultSqliteDatabaseV2) => Result): Result;
}
export interface VaultStoreContext {
	readonly orgId: string;
	readonly vaultEnvironment: string;
	readonly rootKeyRing: RootKekRing;
	readonly rootWrapper: RootKeyWrapperPort;
	readonly resolver: OrgKeyResolver;
	readonly transactions: VaultSqliteTransactionPort;
}
export type OrgKeyFailureReason = Extract<OrgKeyResolveResult, { ok: false }>['reason'];
export type OrgKeyUnavailableFailure = {
	readonly ok: false;
	readonly reason: 'org_key_unavailable';
	readonly keyFailure: OrgKeyFailureReason;
};
export type VaultEnvelopeReadFailure = OrgKeyUnavailableFailure | UnsupportedEnvelopeVersion;
export type VaultWriterFailure =
	| { readonly ok: false; readonly reason: 'stale_writer' | 'org_mismatch' | 'invalid_identifier' }
	| OrgKeyUnavailableFailure;

export function toOrgKeyStoreContext(context: VaultStoreContext): OrgKeyStoreContext {
	const { orgId, vaultEnvironment, rootWrapper, resolver, transactions } = context;
	return {
		orgId,
		vaultEnvironment,
		rootWrapper,
		resolver,
		database: transactions.database,
		transactionSync: <Result>(work: () => Result): Result => transactions.runInTransaction(work),
	};
}
export async function resolveActiveOrgKeyForWrite(
	context: VaultStoreContext,
	nowMs: number,
): Promise<Extract<OrgKeyResolveResult, { ok: true }> | VaultWriterFailure> {
	const result = await ensureActiveOrgKeyForWrite({ ...toOrgKeyStoreContext(context), nowMs });
	if (result.ok) return result;
	const { reason } = result;
	if (reason === 'stale_writer' || reason === 'org_mismatch' || reason === 'invalid_identifier')
		return { ok: false, reason };
	return { ok: false, reason: 'org_key_unavailable', keyFailure: reason };
}

export function isVaultEnvelopeReadFailure(
	result: Awaited<ReturnType<typeof openStoredEnvelopeV2>>,
): result is VaultEnvelopeReadFailure {
	return (
		!result.ok &&
		(result.reason === 'org_key_unavailable' || result.reason === 'unsupported_version')
	);
}

export async function openStoredEnvelopeV2(
	context: VaultStoreContext,
	props: {
		readonly binding: VaultEnvelopeBindingV2;
		readonly envelopeBytes: Uint8Array;
		readonly expectedOrgKeyGeneration: number | null;
	},
): Promise<Awaited<ReturnType<typeof openVaultEnvelopeV2>> | OrgKeyUnavailableFailure> {
	// A damaged header must never select the key or masquerade as an unavailable key.
	const header = parseVaultEnvelopeV2(props.envelopeBytes);
	if (!header.ok) return header;
	if (
		props.expectedOrgKeyGeneration === null ||
		header.fields.orgKeyGeneration !== props.expectedOrgKeyGeneration
	)
		return { ok: false, reason: 'malformed' };
	const resolved = await resolveStoredOrgKey(
		toOrgKeyStoreContext(context),
		props.expectedOrgKeyGeneration,
	);
	if (!resolved.ok)
		return { ok: false, reason: 'org_key_unavailable', keyFailure: resolved.reason };
	return await openVaultEnvelopeV2({
		orgKey: resolved.key,
		binding: props.binding,
		envelopeBytes: props.envelopeBytes,
	});
}

/** UTC RFC 3339 text for the store's TEXT timestamps; the caller always supplies the time. */
export function vaultTimestamp(epochMs: number): string {
	return new Date(epochMs).toISOString();
}

/** Sorted, lower-cased, de-duplicated host list: the one form hints and payloads are compared in. */
export function normalizeAllowedHosts(hosts: readonly string[]): readonly string[] {
	return [...new Set(hosts.map((host) => host.toLowerCase()))].toSorted();
}

export function bytesAreEqual(left: Uint8Array, right: Uint8Array): boolean {
	if (left.byteLength !== right.byteLength) {
		return false;
	}
	return left.every((byte, index) => byte === right[index]);
}
