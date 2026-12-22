import { LocalKeyRingRootWrapper } from '#tool-vault-core/local-key-ring-root-wrapper';
import { OrgKeyResolver } from '#tool-vault-core/org-key-resolver';
import { vaultEnvironmentSchema, type RootKekRing } from '#tool-vault-core/root-kek-ring';
import type {
	ReleaseCredentialResult,
	CredentialDispatchTarget,
	OutboundAuditRecord,
	RecordOutboundAuditResult,
} from '#tool-vault-core/vault-credential-store';
import {
	createVaultLifecycleStore,
	type VaultLifecycleStore,
} from '#tool-vault-core/vault-lifecycle-store';
import type { RootKeyWrapperPort } from '#tool-vault-core/vault-root-wrapper-port';
import type { VaultSqliteTransactionPort } from '#tool-vault-core/vault-store-port';

/** An adapter whose root key ring is absent or invalid may refuse before opening an org store. */
export type RootKeyRingUnavailableFailure = {
	readonly ok: false;
	readonly reason: 'root_key_ring_unavailable';
};
export type UnlockForArmedDispatchResult = ReleaseCredentialResult | RootKeyRingUnavailableFailure;
export type RecordDispatchAuditResult = RecordOutboundAuditResult | 'root_key_ring_unavailable';

export interface CreateOrgVaultSessionProps {
	readonly orgId: string;
	readonly vaultEnvironment: string;
	readonly rootKeyRing: RootKekRing;
	readonly rootWrapper?: RootKeyWrapperPort;
	readonly resolver?: OrgKeyResolver;
	readonly requireExplicitOrgKeyInit?: boolean;
	readonly transactions: VaultSqliteTransactionPort;
}
export interface OrgVaultSession {
	readonly store: VaultLifecycleStore;
	readonly resolver: OrgKeyResolver;
	invalidateKeyCache(): void;
	readonly readForRefresh: VaultLifecycleStore['readCredentialForRefresh'];
	readonly readPendingCeremonyActivation: VaultLifecycleStore['readPendingCeremonyActivation'];
	unlockForArmedDispatch(target: CredentialDispatchTarget): Promise<UnlockForArmedDispatchResult>;
	recordDispatchAudit(record: OutboundAuditRecord): Promise<RecordDispatchAuditResult>;
}

export function createOrgVaultSession(props: CreateOrgVaultSessionProps): OrgVaultSession {
	const resolver = props.resolver ?? new OrgKeyResolver();
	const store = createVaultLifecycleStore({
		...props,
		vaultEnvironment: vaultEnvironmentSchema.parse(props.vaultEnvironment),
		resolver,
		rootWrapper: props.rootWrapper ?? new LocalKeyRingRootWrapper(props.rootKeyRing),
	});
	return {
		store,
		resolver,
		invalidateKeyCache: () => resolver.invalidateAll(),
		readForRefresh: store.readCredentialForRefresh,
		readPendingCeremonyActivation: store.readPendingCeremonyActivation,
		unlockForArmedDispatch: store.releaseCredentialForDispatch,
		recordDispatchAudit: async (record) => store.recordOutboundAudit(record),
	};
}

/**
 * How the dispatch core reaches one org's Vault: through the cloud runtime adapter, or
 * the per-org Node database. The caller proof or authenticated poll capability supplies the org id.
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
