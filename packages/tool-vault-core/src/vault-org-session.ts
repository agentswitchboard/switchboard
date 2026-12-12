import type {
	ReleaseCredentialResult,
	CredentialDispatchTarget,
	OutboundAuditRecord,
	RecordOutboundAuditResult,
} from '#tool-vault-core/vault-credential-store';
import type { VaultKekRing } from '#tool-vault-core/vault-kek-ring';
import type { VaultKeyRingBootResult } from '#tool-vault-core/vault-key-rotation-store';
import {
	createVaultLifecycleStore,
	type VaultLifecycleStore,
} from '#tool-vault-core/vault-lifecycle-store';
import type { VaultSqliteTransactionPort } from '#tool-vault-core/vault-store-port';

/**
 * One organization's Vault as a runtime adapter serves it: the lifecycle store plus the boot
 * gate. No credential leaves, and no audit row is written, until `kek_verifier_v1` has verified
 * the configured `MCP_VAULT_KEKS` against this org's persisted floor. A successful boot is
 * remembered for the session; a refused boot is re-checked on every call and never cached.
 *
 * OrgVaultDO (Cloudflare) and the per-org Node Vault both serve through this one gate.
 */
export type VaultBootRefusal = Extract<VaultKeyRingBootResult, { ok: false }>['reason'];

export type UnlockForArmedDispatchResult =
	| ReleaseCredentialResult
	| {
			readonly ok: false;
			readonly reason: 'vault_boot_refused';
			readonly bootRefusal: VaultBootRefusal;
	  };

export type RecordDispatchAuditResult =
	| RecordOutboundAuditResult
	| { readonly reason: 'vault_boot_refused'; readonly bootRefusal: VaultBootRefusal };

type BootDenied = Extract<UnlockForArmedDispatchResult, { reason: 'vault_boot_refused' }>;
export interface OrgVaultSession {
	readForRefresh(
		props: Parameters<VaultLifecycleStore['readCredentialForRefresh']>[0],
	): Promise<Awaited<ReturnType<VaultLifecycleStore['readCredentialForRefresh']>> | BootDenied>;
	readPendingCeremonyActivation(
		props: { readonly ceremonyId: string },
		nowMs: number,
	): Promise<
		Awaited<ReturnType<VaultLifecycleStore['readPendingCeremonyActivation']>> | BootDenied
	>;
	readonly store: VaultLifecycleStore;
	ensureBooted(nowMs: number): Promise<VaultKeyRingBootResult>;
	unlockForArmedDispatch(
		target: CredentialDispatchTarget,
		nowMs: number,
	): Promise<UnlockForArmedDispatchResult>;
	recordDispatchAudit(
		record: OutboundAuditRecord,
		nowMs: number,
	): Promise<RecordDispatchAuditResult>;
}

export function createOrgVaultSession(props: {
	readonly orgId: string;
	readonly keyRing: VaultKekRing;
	readonly transactions: VaultSqliteTransactionPort;
}): OrgVaultSession {
	const store = createVaultLifecycleStore(props);
	let booted: Extract<VaultKeyRingBootResult, { ok: true }> | null = null;
	const ensureBooted = async (nowMs: number): Promise<VaultKeyRingBootResult> => {
		if (booted !== null) return booted;
		const result = await store.bootKeyRing(nowMs);
		if (result.ok) booted = result;
		return result;
	};
	return {
		store,
		ensureBooted,
		readForRefresh: async (request) => {
			const boot = await ensureBooted(request.nowMs);
			if (!boot.ok) return { ok: false, reason: 'vault_boot_refused', bootRefusal: boot.reason };
			return await store.readCredentialForRefresh(request);
		},
		readPendingCeremonyActivation: async (request, nowMs) => {
			const boot = await ensureBooted(nowMs);
			if (!boot.ok) return { ok: false, reason: 'vault_boot_refused', bootRefusal: boot.reason };
			return await store.readPendingCeremonyActivation(request);
		},
		unlockForArmedDispatch: async (target, nowMs) => {
			const boot = await ensureBooted(nowMs);
			if (!boot.ok) return { ok: false, reason: 'vault_boot_refused', bootRefusal: boot.reason };
			return await store.releaseCredentialForDispatch(target);
		},
		recordDispatchAudit: async (record, nowMs) => {
			const boot = await ensureBooted(nowMs);
			if (!boot.ok) return { reason: 'vault_boot_refused', bootRefusal: boot.reason };
			return store.recordOutboundAudit(record);
		},
	};
}

/**
 * How the dispatch core reaches one org's Vault: through the OrgVaultDO stub on Cloudflare, or
 * the per-org Node database. The org id always comes from the authenticated poll capability.
 */
export interface OrgVaultAccess {
	unlockForArmedDispatch(
		orgId: string,
		target: CredentialDispatchTarget,
	): Promise<UnlockForArmedDispatchResult>;
	recordDispatchAudit(
		orgId: string,
		record: OutboundAuditRecord,
	): Promise<RecordDispatchAuditResult>;
}
