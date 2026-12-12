import {
	cancelOAuthCeremony,
	consumeOAuthCeremony,
	createOAuthCeremony,
	listCeremoniesPendingCentralSync,
	readPendingCeremonyActivation,
	promoteOAuthCeremonyResult,
	stageOAuthCeremonyResult,
} from '#tool-vault-core/vault-ceremony-store';
import {
	acknowledgeHealthProjection,
	acquireRefreshLease,
	listPendingHealthProjections,
	purgeCredential,
	recordOutboundAudit,
	recordRefreshFailure,
	readCredentialForRefresh,
	releaseCredentialForDispatch,
	writeRefreshedCredential,
} from '#tool-vault-core/vault-credential-store';
import {
	bootVaultKeyRing,
	canRetireVaultKek,
	sweepVaultKekRotation,
} from '#tool-vault-core/vault-key-rotation-store';
import { readOAuthClient, saveOAuthClient } from '#tool-vault-core/vault-oauth-client-store';
import type { VaultStoreContext } from '#tool-vault-core/vault-store-port';

/**
 * One organization's Vault lifecycle store: every Group D mutation, bound to its org id, key
 * ring and injected SQLite transaction port. Runtime adapters (OrgVaultDO, the Node Vault)
 * construct it once per org and call `bootKeyRing` before anything else.
 */
type WithoutContext<Operation> = Operation extends (
	context: VaultStoreContext,
	...rest: infer Rest
) => infer Result
	? (...rest: Rest) => Result
	: never;

export interface VaultLifecycleStore {
	readonly orgId: string;
	readonly bootKeyRing: WithoutContext<typeof bootVaultKeyRing>;
	readonly sweepKekRotation: WithoutContext<typeof sweepVaultKekRotation>;
	readonly canRetireKek: WithoutContext<typeof canRetireVaultKek>;
	readonly saveOAuthClient: WithoutContext<typeof saveOAuthClient>;
	readonly readOAuthClient: WithoutContext<typeof readOAuthClient>;
	readonly createOAuthCeremony: WithoutContext<typeof createOAuthCeremony>;
	readonly consumeOAuthCeremony: WithoutContext<typeof consumeOAuthCeremony>;
	readonly stageOAuthCeremonyResult: WithoutContext<typeof stageOAuthCeremonyResult>;
	readonly readPendingCeremonyActivation: WithoutContext<typeof readPendingCeremonyActivation>;
	readonly promoteOAuthCeremonyResult: WithoutContext<typeof promoteOAuthCeremonyResult>;
	readonly cancelOAuthCeremony: WithoutContext<typeof cancelOAuthCeremony>;
	readonly listCeremoniesPendingCentralSync: WithoutContext<
		typeof listCeremoniesPendingCentralSync
	>;
	readonly purgeCredential: WithoutContext<typeof purgeCredential>;
	readonly acquireRefreshLease: WithoutContext<typeof acquireRefreshLease>;
	readonly writeRefreshedCredential: WithoutContext<typeof writeRefreshedCredential>;
	readonly recordRefreshFailure: WithoutContext<typeof recordRefreshFailure>;
	readonly listPendingHealthProjections: WithoutContext<typeof listPendingHealthProjections>;
	readonly acknowledgeHealthProjection: WithoutContext<typeof acknowledgeHealthProjection>;
	readonly readCredentialForRefresh: WithoutContext<typeof readCredentialForRefresh>;
	readonly releaseCredentialForDispatch: WithoutContext<typeof releaseCredentialForDispatch>;
	readonly recordOutboundAudit: WithoutContext<typeof recordOutboundAudit>;
}

export function createVaultLifecycleStore(context: VaultStoreContext): VaultLifecycleStore {
	return {
		orgId: context.orgId,
		bootKeyRing: async (nowMs) => await bootVaultKeyRing(context, nowMs),
		sweepKekRotation: async (props) => await sweepVaultKekRotation(context, props),
		canRetireKek: (props) => canRetireVaultKek(context, props),
		saveOAuthClient: async (props) => await saveOAuthClient(context, props),
		readOAuthClient: async (props) => await readOAuthClient(context, props),
		createOAuthCeremony: async (props) => await createOAuthCeremony(context, props),
		consumeOAuthCeremony: async (props) => await consumeOAuthCeremony(context, props),
		stageOAuthCeremonyResult: async (props) => await stageOAuthCeremonyResult(context, props),
		readPendingCeremonyActivation: async (props) =>
			await readPendingCeremonyActivation(context, props),
		promoteOAuthCeremonyResult: async (props) => await promoteOAuthCeremonyResult(context, props),
		cancelOAuthCeremony: (props) => cancelOAuthCeremony(context, props),
		listCeremoniesPendingCentralSync: () => listCeremoniesPendingCentralSync(context),
		purgeCredential: (props) => purgeCredential(context, props),
		acquireRefreshLease: (props) => acquireRefreshLease(context, props),
		writeRefreshedCredential: async (props) => await writeRefreshedCredential(context, props),
		recordRefreshFailure: (props) => recordRefreshFailure(context, props),
		listPendingHealthProjections: () => listPendingHealthProjections(context),
		acknowledgeHealthProjection: (props) => acknowledgeHealthProjection(context, props),
		readCredentialForRefresh: async (props) => await readCredentialForRefresh(context, props),
		releaseCredentialForDispatch: async (target) =>
			await releaseCredentialForDispatch(context, target),
		recordOutboundAudit: (record) => recordOutboundAudit(context, record),
	};
}
