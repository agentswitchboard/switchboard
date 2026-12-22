import {
	initializeOrgKey,
	inspectOrgKeyLifecycle,
	rotateOrgKey,
	retireOrgKey,
	type OrgKeyStoreContext,
} from '#tool-vault-core/org-key-lifecycle-store';
import { sweepOrgKeyRewrap } from '#tool-vault-core/org-key-rewrap-sweep';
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
	releaseRefreshLease,
	listPendingHealthProjections,
	purgeCredential,
	recordOutboundAudit,
	recordRefreshFailure,
	readCredentialForRefresh,
	releaseCredentialForDispatch,
	writeRefreshedCredential,
} from '#tool-vault-core/vault-credential-store';
import { readOAuthClient, saveOAuthClient } from '#tool-vault-core/vault-oauth-client-store';
import { toOrgKeyStoreContext, type VaultStoreContext } from '#tool-vault-core/vault-store-port';

type BoundKeyOperation<Operation extends (context: never) => unknown> = (
	props: Omit<Parameters<Operation>[0], keyof OrgKeyStoreContext>,
) => ReturnType<Operation>;
type WithoutContext<Operation> = Operation extends (
	context: VaultStoreContext,
	...rest: infer Rest
) => infer Result
	? (...rest: Rest) => Result
	: never;

export interface VaultLifecycleStore {
	readonly orgId: string;
	readonly inspectOrgKeyLifecycle: () => ReturnType<typeof inspectOrgKeyLifecycle>;
	readonly initializeOrgKey: BoundKeyOperation<typeof initializeOrgKey>;
	readonly rotateOrgKey: BoundKeyOperation<typeof rotateOrgKey>;
	readonly retireOrgKey: BoundKeyOperation<typeof retireOrgKey>;
	readonly sweepOrgKeyRewrap: BoundKeyOperation<typeof sweepOrgKeyRewrap>;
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
	readonly releaseRefreshLease: WithoutContext<typeof releaseRefreshLease>;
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
	const keys = toOrgKeyStoreContext(context);
	return {
		orgId: context.orgId,
		inspectOrgKeyLifecycle: () => inspectOrgKeyLifecycle(keys.database),
		initializeOrgKey: ({ nowMs }) => initializeOrgKey({ ...keys, nowMs }),
		rotateOrgKey: ({ nowMs, expectedActiveGeneration }) =>
			rotateOrgKey({ ...keys, nowMs, expectedActiveGeneration }),
		retireOrgKey: ({ nowMs, orgKeyGeneration }) =>
			retireOrgKey({ ...keys, nowMs, orgKeyGeneration }),
		sweepOrgKeyRewrap: ({ batchSize, cursor }) =>
			sweepOrgKeyRewrap({ ...keys, batchSize, ...(cursor ? { cursor } : {}) }),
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
		releaseRefreshLease: (props) => releaseRefreshLease(context, props),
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
