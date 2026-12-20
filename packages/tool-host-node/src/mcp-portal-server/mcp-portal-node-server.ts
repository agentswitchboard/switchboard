import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createMcpPortalCallerTokenVerifier } from '@agent-collaboration/tool-access/contracts';
import {
	createRealTimeApprovalClock,
	createStatelessMcpIngress,
	type ApprovalWaitClock,
	type VaultDispatchPort,
} from '@agent-collaboration/tool-host-core';
import {
	createCentralPortalRpcClient,
	createVaultOutboundGuard,
	createVaultPortalDispatch,
	parseRootKekRing,
	vaultEnvironmentSchema,
} from '@agent-collaboration/tool-vault-core';
import { toNodeHandler } from '@modelcontextprotocol/node';

import {
	createNodeCentralPortalFetch,
	type NodeCentralPortalTarget,
} from '#node-host/mcp-portal-server/node-central-portal-transport';
import { openNodeOrgVaultDirectory } from '#node-host/mcp-portal-server/node-org-vault-directory';
import {
	pinnedHttpsOutboundFetch,
	resolveHostAddressesWithNodeDns,
} from '#node-host/mcp-portal-server/node-pinned-outbound-fetch';

/**
 * The self-hosted MCP Portal in one Node process (program design §1a, D15): the same stateless
 * `tool-host-core` ingress the Cloudflare Portal Worker runs, composed in-process with the same
 * `tool-vault-core` dispatch the private Vault Worker runs, over per-org `better-sqlite3` Vault
 * databases and a private Central transport. Cloudflare's Service Binding becomes a direct call;
 * nothing else differs.
 *
 * This module's public types name no Vault-core type: the published declaration closure of
 * `tool-host-node` stays free of the Vault store's Drizzle types (checked by `portal-exports`).
 */
export interface NodeVaultDispatch {
	readonly dispatch: VaultDispatchPort;
	close(): void;
}

/** One credential-bearing request after the Vault's outbound guard checked it. */
export interface NodeVaultOutboundRequest {
	readonly method: 'POST';
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
	readonly redirect: 'manual';
	readonly signal: AbortSignal;
	/** The addresses the guard resolved and checked; connect only to one of these. */
	readonly resolvedAddresses: readonly string[];
}

/** The Node Vault's outbound ports: name resolution and the guarded request itself. */
export interface NodeVaultOutboundPorts {
	readonly fetch: (url: string, init: NodeVaultOutboundRequest) => Promise<Response>;
	readonly resolveHostAddresses: (
		hostname: string,
		signal: AbortSignal,
	) => Promise<readonly string[]>;
}

export interface CreateNodeVaultDispatchProps {
	/** Private directory holding one `<org_id>.sqlite` Vault database per organization. */
	readonly vaultDirectory: string;
	/** Validated at startup, before any organization database is opened. */
	readonly rootKeyRingJson: string;
	readonly vaultEnvironment: string;
	readonly central: NodeCentralPortalTarget;
	readonly nowMs?: () => number;
	readonly callerAuth?: {
		readonly issuer: string;
		readonly jwksUrl: string;
		readonly jwksFetch?: typeof fetch;
	};
	/** Defaults to system DNS plus a connection pinned to the checked address. */
	readonly outbound?: NodeVaultOutboundPorts;
}

export function createNodeVaultDispatch(props: CreateNodeVaultDispatchProps): NodeVaultDispatch {
	const parsedRing = parseRootKekRing(props.rootKeyRingJson);
	if (!parsedRing.ok) {
		throw new Error(`Vault root key ring is not usable: ${parsedRing.reason}`);
	}
	const rootKeyRing = parsedRing.ring;
	const vaultEnvironment = vaultEnvironmentSchema.parse(props.vaultEnvironment);
	const nowMs = props.nowMs ?? ((): number => Date.now());
	const auth = props.callerAuth;
	const callerTokenVerifier =
		auth === undefined
			? undefined
			: createMcpPortalCallerTokenVerifier({
					issuer: auth.issuer,
					jwksUrl: new URL(auth.jwksUrl),
					now: nowMs,
					...(auth.jwksFetch === undefined ? {} : { jwksFetch: auth.jwksFetch }),
				});
	const vaults = openNodeOrgVaultDirectory({
		directory: props.vaultDirectory,
		rootKeyRing,
		vaultEnvironment,
	});
	return {
		dispatch: createVaultPortalDispatch({
			...(callerTokenVerifier === undefined ? {} : { callerTokenVerifier }),
			rootKeyRing,
			vaultEnvironment,
			nowMs,
			central: createCentralPortalRpcClient(createNodeCentralPortalFetch(props.central)),
			orgVaults: vaults.access,
			outbound: createVaultOutboundGuard({
				fetch: props.outbound?.fetch ?? pinnedHttpsOutboundFetch,
				resolveHostAddresses:
					props.outbound?.resolveHostAddresses ?? resolveHostAddressesWithNodeDns,
			}),
		}),
		close: () => {
			vaults.close();
		},
	};
}

export interface StartMcpPortalNodeServerProps {
	readonly vaultDispatch: VaultDispatchPort;
	readonly hostname: string;
	readonly port: number;
	readonly clock?: ApprovalWaitClock;
	readonly heartbeatIntervalMs?: number;
	readonly pollIntervalMs?: number;
}

export interface McpPortalNodeServer {
	/** `http://<host>:<port>`; MCP is served at `/workspaces/<workspace_id>/mcp`. */
	readonly origin: string;
	close(): Promise<void>;
}

export async function startMcpPortalNodeServer(
	props: StartMcpPortalNodeServerProps,
): Promise<McpPortalNodeServer> {
	const ingress = createStatelessMcpIngress({
		vault: props.vaultDispatch,
		clock: props.clock ?? createRealTimeApprovalClock(),
		...(props.heartbeatIntervalMs === undefined
			? {}
			: { heartbeatIntervalMs: props.heartbeatIntervalMs }),
		...(props.pollIntervalMs === undefined ? {} : { pollIntervalMs: props.pollIntervalMs }),
	});
	const handle = toNodeHandler({ fetch: async (request) => await ingress.handle(request) });
	const server = createServer((request, response) => {
		void handle(
			{
				method: request.method ?? 'POST',
				url: request.url ?? '/',
				headers: request.headers,
				[Symbol.asyncIterator]: () => request[Symbol.asyncIterator](),
			},
			response,
		);
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(props.port, props.hostname, () => {
			server.off('error', reject);
			resolve();
		});
	});
	const address: AddressInfo | string | null = server.address();
	if (address === null || typeof address === 'string') {
		throw new Error('MCP Portal Node server did not bind a TCP address');
	}
	const host = address.family === 'IPv6' ? `[${address.address}]` : address.address;
	return {
		origin: `http://${host}:${String(address.port)}`,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => {
				server.close((error) => {
					if (error === undefined) resolve();
					else reject(error);
				});
			});
		},
	};
}
