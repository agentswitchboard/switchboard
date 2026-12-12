import {
	completeOAuthCallback,
	createCentralPortalRpcClient,
	parseVaultKekRing,
} from '@agent-collaboration/tool-vault-core';

import type { CreateNodeVaultDispatchProps } from '#node-host/mcp-portal-server/mcp-portal-node-server';
import { createNodeCentralPortalFetch } from '#node-host/mcp-portal-server/node-central-portal-transport';
import { openNodeOrgVaultDirectory } from '#node-host/mcp-portal-server/node-org-vault-directory';
import {
	pinnedHttpsOutboundFetch,
	resolveHostAddressesWithNodeDns,
} from '#node-host/mcp-portal-server/node-pinned-outbound-fetch';

export interface NodeVaultOAuthCallbackClient {
	completeCallback(request: {
		readonly code: string;
		readonly state: string;
		readonly sessionPersonId: string;
		readonly redirectUri: string;
	}): Promise<unknown>;
	close(): void;
}

/** A provider-specific verifier runs in the Vault host. Only its verified identity reaches Central. */
export interface NodeVaultIdentityRequest {
	readonly connectorId: string;
	readonly client: {
		readonly clientConfigId: string;
		readonly connectorId: string;
		readonly clientMode: 'mcp_dcr' | 'cimd' | 'platform_app' | 'org_byo_app';
		readonly issuerUrl: string;
		readonly tokenEndpointUrl: string;
		readonly clientId: string;
		readonly clientSecret: string | null;
	};
	readonly tokenResponse: {
		readonly accessToken: string;
		readonly tokenType: string;
		readonly refreshToken: string | null;
		readonly accessExpiresAtMs: number | null;
		readonly grantedScopes: readonly string[] | null;
		readonly idToken: string | null;
	};
	readonly signal: AbortSignal;
}

export interface CreateNodeVaultOAuthCallbackProps extends Omit<
	CreateNodeVaultDispatchProps,
	'callerAuth'
> {
	readonly resolveIdentity: (request: NodeVaultIdentityRequest) => Promise<
		| {
				readonly ok: true;
				readonly providerSubject: string;
				readonly grantedScopes: readonly string[];
				readonly allowedHosts: readonly string[];
				readonly ownerPersonId: string | null;
		  }
		| { readonly ok: false; readonly reason: 'identity_unverified' | 'transient_upstream_error' }
	>;
}

export function createNodeVaultOAuthCallbackClient(
	props: CreateNodeVaultOAuthCallbackProps,
): NodeVaultOAuthCallbackClient {
	const parsed = parseVaultKekRing(props.kekRingJson);
	if (!parsed.ok) throw new Error('Invalid Vault key ring');
	const nowMs = props.nowMs ?? (() => Date.now());
	const central = createCentralPortalRpcClient(createNodeCentralPortalFetch(props.central));
	const directory = openNodeOrgVaultDirectory({
		directory: props.vaultDirectory,
		keyRing: parsed.keyRing,
		nowMs,
	});
	return {
		completeCallback: async (request) =>
			await completeOAuthCallback(
				{
					keyRing: parsed.keyRing,
					nowMs,
					central,
					orgVaults: {
						openSession(orgId) {
							const session = directory.sessionFor(orgId);
							if (!session) throw new Error('Invalid Vault organization');
							return session;
						},
					},
					resolveIdentity: props.resolveIdentity,
					fetch: props.outbound?.fetch ?? pinnedHttpsOutboundFetch,
					resolveHostAddresses:
						props.outbound?.resolveHostAddresses ?? resolveHostAddressesWithNodeDns,
				},
				request,
			),
		close: () => directory.close(),
	};
}
