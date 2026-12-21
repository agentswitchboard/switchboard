import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';

import {
	portalJsonObjectSchema,
	type ApprovalPollDecision,
	type VaultDispatchPort,
	type VaultEvaluateAndStartResult,
} from '@agent-collaboration/tool-host-core';
import {
	createNodeVaultDispatch,
	nodeOrgVaultFilePath,
	startMcpPortalNodeServer,
	type NodeVaultDispatch,
} from '@agent-collaboration/tool-host-node';
import {
	createOrgVaultSession,
	parseRootKekRing,
	type OrgVaultSession,
	type VaultCredentialMaterial,
} from '@agent-collaboration/tool-vault-core';
import { openNodeVaultSqliteDatabase } from '@agent-collaboration/tool-vault-core/node-sqlite';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { z } from 'zod';

import type { ControlledPortalPeers } from '#worker-host/mcp-portal-worker/controlled-portal-peers-test-fixture';

/**
 * The two Portal host legs, built from production compositions over the same controlled peers.
 * Both serve the same persisted `tool-vault-core` Vault (`createNodeVaultDispatch`, per-org
 * `better-sqlite3`, Central over its Unix socket); they differ in how the Portal reaches it:
 *
 * - **workerd**: the production Portal Worker entry -> the real `VAULT_DISPATCH` Service Binding
 *   RPC -> the test-only `VaultRpcBridge` entrypoint -> that persisted Vault over HTTP. The
 *   private Vault Worker itself lives in the private cloud repository.
 * - **node**: `startMcpPortalNodeServer` -> `createNodeVaultDispatch` in-process.
 *
 * Each leg serves two origins. `production` is the Portal over the real Vault (B1 refuses every
 * caller-token start). `wait` adds the one controlled seam, a front answering `evaluateAndStart`
 * from the test's start plan while every poll goes to the real Vault, plus the shared test clock.
 */
export type PortalHostLegName = 'workerd' | 'node';

export interface PortalHostLeg {
	readonly name: PortalHostLegName;
	readonly productionOrigin: string;
	readonly waitOrigin: string;
	seedCredential(props: SeedCredentialProps): Promise<void>;
	close(): Promise<void>;
}

export interface SeedCredentialProps {
	readonly orgId: string;
	readonly ceremonyId: string;
	readonly personId: string;
	readonly connectorId: string;
	readonly accountId: string;
	readonly material: VaultCredentialMaterial;
	readonly nowMs: number;
}

export interface StartPortalHostLegProps {
	readonly peers: ControlledPortalPeers;
	readonly rootKeyRingJson: string;
	readonly vaultEnvironment: string;
	/** Persisted Vault state for this leg; reused across restarts. */
	readonly stateDirectory: string;
	readonly waitIntervalMs: number;
}

async function bundle(entry: string): Promise<string> {
	const result = await build({
		entryPoints: [entry],
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'browser',
		conditions: ['workerd', 'worker', 'browser'],
		external: ['cloudflare:workers', 'node:*'],
	});
	const script = result.outputFiles[0]?.text;
	if (script === undefined) throw new Error(`Missing bundle for ${entry}`);
	return script;
}

interface PortalWorkerScripts {
	readonly vaultBridge: string;
	readonly portal: string;
	readonly portalWait: string;
	readonly vaultFront: string;
}

let bundled: Promise<PortalWorkerScripts> | undefined;
function workerScripts(): Promise<PortalWorkerScripts> {
	bundled ??= (async () => {
		const [vaultBridge, portal, portalWait, vaultFront] = await Promise.all([
			bundle('packages/tool-host-cloudflare/src/test-fixtures/vault-rpc-bridge-entrypoint.ts'),
			bundle('packages/tool-host-cloudflare/src/mcp-portal-worker/mcp-portal-worker-entry.ts'),
			bundle(
				'packages/tool-host-cloudflare/src/test-fixtures/controlled-clock-portal-entrypoint.ts',
			),
			bundle(
				'packages/tool-host-cloudflare/src/test-fixtures/pending-start-vault-front-entrypoint.ts',
			),
		]);
		return { vaultBridge, portal, portalWait, vaultFront };
	})();
	return bundled;
}

/** The persisted Vault both legs serve: Central over the peers' socket, outbound to the peers. */
function createPeerBackedNodeVault(props: StartPortalHostLegProps): NodeVaultDispatch {
	return createNodeVaultDispatch({
		vaultDirectory: props.stateDirectory,
		rootKeyRingJson: props.rootKeyRingJson,
		vaultEnvironment: props.vaultEnvironment,
		nowMs: () => props.peers.clock.nowMs(),
		central: { kind: 'unix_socket', socketPath: props.peers.centralSocketPath },
		outbound: {
			fetch: async (url, init) => {
				const target = new URL(url);
				return await fetch(`${props.peers.origin}${target.pathname}${target.search}`, {
					method: init.method,
					headers: init.headers,
					body: init.body,
					redirect: init.redirect,
					signal: init.signal,
				});
			},
			resolveHostAddresses: async (hostname) => props.peers.dnsAnswers.get(hostname) ?? [],
		},
	});
}

/** Seeds the same per-org file the Vault serves, through the Vault lifecycle store. */
async function seedNodeVaultCredential(
	props: StartPortalHostLegProps,
	seed: SeedCredentialProps,
): Promise<void> {
	const parsedRing = parseRootKekRing(props.rootKeyRingJson);
	if (!parsedRing.ok) throw new Error(parsedRing.reason);
	const database = openNodeVaultSqliteDatabase({
		filePath: nodeOrgVaultFilePath(props.stateDirectory, seed.orgId),
	});
	try {
		await seedThroughSession(
			createOrgVaultSession({
				orgId: seed.orgId,
				rootKeyRing: parsedRing.ring,
				vaultEnvironment: props.vaultEnvironment,
				transactions: database.transactions,
			}),
			seed,
		);
	} finally {
		database.close();
	}
}

const vaultRpcCallSchema = z.discriminatedUnion('method', [
	z.object({
		method: z.literal('listTools'),
		request: z.object({ workspaceId: z.string(), callerToken: z.string() }),
	}),
	z.object({
		method: z.literal('evaluateAndStart'),
		request: z.object({
			workspaceId: z.string(),
			callerToken: z.string(),
			toolName: z.string(),
			arguments: portalJsonObjectSchema,
			operationKey: z.string().nullable(),
		}),
	}),
	z.object({
		method: z.literal('pollDecision'),
		request: z.object({
			workspaceId: z.string(),
			operationId: z.string(),
			pollCapability: z.string(),
		}),
	}),
]);

async function answerVaultRpc(
	vault: VaultDispatchPort,
	request: IncomingMessage,
	response: ServerResponse,
): Promise<void> {
	if (request.method !== 'POST' || request.url !== '/__vault-rpc') {
		response.writeHead(404, { 'content-type': 'application/json' });
		response.end(JSON.stringify({ error: 'not-found' }));
		return;
	}
	const call = vaultRpcCallSchema.parse(JSON.parse(await text(request)));
	let reply: unknown;
	switch (call.method) {
		case 'listTools':
			reply = await vault.listTools(call.request);
			break;
		case 'evaluateAndStart':
			reply = await vault.evaluateAndStart(call.request);
			break;
		case 'pollDecision':
			reply = await vault.pollDecision(call.request);
			break;
		default: {
			const unhandled: never = call;
			throw new Error(`unhandled Vault RPC ${JSON.stringify(unhandled)}`);
		}
	}
	response.writeHead(200, { 'content-type': 'application/json' });
	response.end(JSON.stringify(reply));
}

/** The `VAULT_PEER` the workerd `VaultRpcBridge` calls: one local HTTP server over the Vault. */
async function startVaultRpcPeer(
	vault: VaultDispatchPort,
): Promise<{ readonly address: string; close(): Promise<void> }> {
	const server: Server = createServer((request, response) => {
		void answerVaultRpc(vault, request, response).catch(() => {
			if (!response.headersSent) response.writeHead(500);
			response.end();
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve);
	});
	const address: AddressInfo | string | null = server.address();
	if (address === null || typeof address === 'string') throw new Error('Vault peer did not bind');
	return {
		address: `127.0.0.1:${String(address.port)}`,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
		},
	};
}

async function startWorkerdLeg(props: StartPortalHostLegProps): Promise<PortalHostLeg> {
	const scripts = await workerScripts();
	const vault = createPeerBackedNodeVault(props);
	const vaultPeer = await startVaultRpcPeer(vault.dispatch);
	const peers = { external: { address: new URL(props.peers.origin).host, http: {} } };
	const base = { modules: true, compatibilityDate: '2026-08-15' };
	const directSocket = [{ host: '127.0.0.1', port: 0 }];
	const converted = convertV4MiniflareOptions({
		workers: [
			{
				...base,
				name: 'vault-bridge',
				script: scripts.vaultBridge,
				serviceBindings: { VAULT_PEER: { external: { address: vaultPeer.address, http: {} } } },
			},
			{
				...base,
				name: 'portal',
				script: scripts.portal,
				serviceBindings: {
					VAULT_DISPATCH: { name: 'vault-bridge', entrypoint: 'VaultRpcBridge' },
				},
				unsafeDirectSockets: directSocket,
			},
			{
				...base,
				name: 'vault-front',
				script: scripts.vaultFront,
				serviceBindings: {
					REAL_VAULT: { name: 'vault-bridge', entrypoint: 'VaultRpcBridge' },
					START_PLAN: peers,
				},
			},
			{
				...base,
				name: 'portal-wait',
				script: scripts.portalWait,
				bindings: { WAIT_INTERVAL_MS: String(props.waitIntervalMs) },
				serviceBindings: {
					VAULT_DISPATCH: { name: 'vault-front', entrypoint: 'PendingStartVaultFront' },
					TEST_CLOCK: peers,
				},
				unsafeDirectSockets: directSocket,
			},
		],
	});
	const runtime = new Miniflare(converted);
	const [productionUrl, waitUrl] = await Promise.all([
		runtime.unsafeGetDirectURL('portal'),
		runtime.unsafeGetDirectURL('portal-wait'),
	]);
	return {
		name: 'workerd',
		productionOrigin: productionUrl.origin,
		waitOrigin: waitUrl.origin,
		seedCredential: async (seed) => {
			await seedNodeVaultCredential(props, seed);
		},
		close: async () => {
			await runtime.dispose();
			await vaultPeer.close();
			vault.close();
		},
	};
}

const plannedStartSchema = z.object({
	kind: z.literal('pending'),
	operationId: z.string(),
	pollCapability: z.string(),
	expiresAtMs: z.number(),
});

async function startNodeLeg(props: StartPortalHostLegProps): Promise<PortalHostLeg> {
	const vault = createPeerBackedNodeVault(props);
	const front: VaultDispatchPort = {
		listTools: async (request) => await vault.dispatch.listTools(request),
		pollDecision: async (request): Promise<ApprovalPollDecision> =>
			await vault.dispatch.pollDecision(request),
		evaluateAndStart: async (request): Promise<VaultEvaluateAndStartResult> => {
			const response = await fetch(`${props.peers.origin}/start`, {
				method: 'POST',
				body: JSON.stringify({ toolName: request.toolName, arguments: request.arguments }),
			});
			return plannedStartSchema.parse(await response.json());
		},
	};
	const production = await startMcpPortalNodeServer({
		vaultDispatch: vault.dispatch,
		hostname: '127.0.0.1',
		port: 0,
	});
	const wait = await startMcpPortalNodeServer({
		vaultDispatch: front,
		hostname: '127.0.0.1',
		port: 0,
		clock: props.peers.clock,
		heartbeatIntervalMs: props.waitIntervalMs,
		pollIntervalMs: props.waitIntervalMs,
	});
	return {
		name: 'node',
		productionOrigin: production.origin,
		waitOrigin: wait.origin,
		seedCredential: async (seed) => {
			await seedNodeVaultCredential(props, seed);
		},
		close: async () => {
			await Promise.all([production.close(), wait.close()]);
			vault.close();
		},
	};
}

async function seedThroughSession(
	session: OrgVaultSession,
	seed: SeedCredentialProps,
): Promise<void> {
	const created = await session.store.createOAuthCeremony({
		ceremonyId: seed.ceremonyId,
		personId: seed.personId,
		connectorId: seed.connectorId,
		accountId: seed.accountId,
		expectedPriorGeneration: 0,
		targetGeneration: 1,
		pkceVerifier: 'synthetic-verifier',
		expiresAtMs: seed.nowMs + 900_000,
		nowMs: seed.nowMs,
	});
	if (!created.ok) throw new Error(created.reason);
	const consumed = await session.store.consumeOAuthCeremony({
		sealedState: created.sealedState,
		sessionPersonId: seed.personId,
		nowMs: seed.nowMs,
	});
	if (!consumed.ok) throw new Error(consumed.reason);
	const staged = await session.store.stageOAuthCeremonyResult({
		nowMs: seed.nowMs,
		ceremonyId: seed.ceremonyId,
		material: seed.material,
	});
	if (!staged.ok) throw new Error(staged.reason);
	const promoted = await session.store.promoteOAuthCeremonyResult({
		ceremonyId: seed.ceremonyId,
		nowMs: seed.nowMs,
	});
	if (!promoted.ok) throw new Error(promoted.reason);
}

export async function startPortalHostLeg(
	name: PortalHostLegName,
	props: StartPortalHostLegProps,
): Promise<PortalHostLeg> {
	return name === 'workerd' ? await startWorkerdLeg(props) : await startNodeLeg(props);
}
