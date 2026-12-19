import type { McpPortalCallerTokenVerifier } from '@agent-collaboration/tool-access/contracts';
import type { VaultDispatchPort } from '@agent-collaboration/tool-host-core';
import { expect } from 'vitest';

import { createCentralPortalRpcClient } from '#tool-vault-core/central-portal-rpc-contracts';
import type { RootKekRing } from '#tool-vault-core/root-kek-ring';
import { createOrgVaultSession, type OrgVaultAccess } from '#tool-vault-core/vault-org-session';
import { createVaultOutboundGuard } from '#tool-vault-core/vault-outbound-guard';
import { createVaultPortalDispatch } from '#tool-vault-core/vault-portal-dispatch';
import { seedCredentialThroughCeremony } from '#tool-vault-core/vault-portal-dispatch-test-fixture';
import type {
	ControlledCentral,
	LocalUpstream,
} from '#tool-vault-core/vault-portal-dispatch-test-fixture';
import {
	syntheticRootKeyRing,
	vaultEnvironment,
	syntheticUuidV7,
	connectorLinear,
	accountLinear,
	alice,
	credentialMaterial,
	orgA,
	type TemporaryVaultFile,
} from '#tool-vault-core/vault-store-test-fixture';

export function createTestDispatch(props: {
	readonly rootKeyRing: RootKekRing;
	readonly orgVaults?: OrgVaultAccess;
	readonly callerTokenVerifier?: McpPortalCallerTokenVerifier;
	readonly central: ControlledCentral;
	readonly upstream: LocalUpstream;
	readonly nowMs: number;
	readonly vaultFile: TemporaryVaultFile;
	readonly resolve: () => readonly string[];
	readonly deadline: (timeoutMs: number) => AbortSignal;
}): VaultDispatchPort {
	const { rootKeyRing, callerTokenVerifier, central, upstream, nowMs, vaultFile } = props;
	const { database } = vaultFile.open(rootKeyRing);
	const session = createOrgVaultSession({
		orgId: orgA,
		rootKeyRing,
		vaultEnvironment,
		transactions: database.transactions,
	});
	const orgVaults: OrgVaultAccess = props.orgVaults ?? {
		unlockForArmedDispatch: async (orgId, target) => {
			expect(orgId).toBe(orgA);
			return await session.unlockForArmedDispatch(target);
		},
		recordDispatchAudit: async (orgId, record) => {
			expect(orgId).toBe(orgA);
			return await session.recordDispatchAudit(record);
		},
	};
	return createVaultPortalDispatch({
		...(callerTokenVerifier === undefined ? {} : { callerTokenVerifier }),
		rootKeyRing,
		vaultEnvironment,
		nowMs: () => nowMs,
		central: createCentralPortalRpcClient(central.fetchCentral),
		orgVaults,
		outbound: createVaultOutboundGuard({
			fetch: async (url, init) =>
				await fetch(`${upstream.origin}${new URL(url).pathname}`, {
					method: init.method,
					headers: init.headers,
					body: init.body,
					redirect: init.redirect,
					signal: init.signal,
				}),
			resolveHostAddresses: async () => props.resolve(),
			createDeadlineSignal: props.deadline,
		}),
	});
}

export async function seedTestDispatchVault(
	vaultFile: TemporaryVaultFile,
	nowMs: number,
	accessToken: string,
): Promise<void> {
	const { store } = vaultFile.open(syntheticRootKeyRing(1));
	await seedCredentialThroughCeremony(store, {
		ceremonyId: syntheticUuidV7(1),
		personId: alice,
		connectorId: connectorLinear,
		accountId: accountLinear,
		targetGeneration: 1,
		material: credentialMaterial(accessToken, { allowedHosts: ['api.linear.example'] }),
		nowMs,
	});
}
