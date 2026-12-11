import type {
	ApprovalPollDecision,
	VaultDispatchPort,
	VaultEvaluateAndStartResult,
} from '@agent-collaboration/tool-host-core';
import {
	createNodeVaultDispatch,
	nodeOrgVaultFilePath,
	startMcpPortalNodeServer,
} from '@agent-collaboration/tool-host-node';
import {
	createOrgVaultSession,
	parseVaultKekRing,
	type OrgVaultSession,
	type VaultCredentialMaterial,
} from '@agent-collaboration/tool-vault-core';
import { openNodeVaultSqliteDatabase } from '@agent-collaboration/tool-vault-core/node-sqlite';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { z } from 'zod';

import type { ControlledPortalPeers } from '#worker-host/mcp-portal-worker/controlled-portal-peers-test-fixture';

/**
 * The two Portal host legs, built from production compositions over the same controlled peers:
 *
 * - **workerd**: the Portal Worker entry -> `VAULT_DISPATCH` Service Binding -> the Vault Worker
 *   (`VaultDispatch`, real `OrgVaultDO` on DO SQLite) -> `CENTRAL_MCP` and outbound `fetch`.
 * - **node**: `startMcpPortalNodeServer` -> `createNodeVaultDispatch` in-process -> per-org
 *   `better-sqlite3` Vault -> Central over its Unix socket.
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
	readonly kekRingJson: string;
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
	readonly vault: string;
	readonly vaultSeed: string;
	readonly portal: string;
	readonly portalWait: string;
	readonly vaultFront: string;
}

let bundled: Promise<PortalWorkerScripts> | undefined;
function workerScripts(): Promise<PortalWorkerScripts> {
	bundled ??= (async () => {
		const [vault, vaultSeed, portal, portalWait, vaultFront] = await Promise.all([
			bundle('packages/tool-vault-cloudflare/src/index.ts'),
			bundle('packages/tool-vault-cloudflare/src/test-fixtures/org-vault-proof-entrypoint.ts'),
			bundle('packages/tool-host-cloudflare/src/mcp-portal-worker/mcp-portal-worker-entry.ts'),
			bundle(
				'packages/tool-host-cloudflare/src/test-fixtures/controlled-clock-portal-entrypoint.ts',
			),
			bundle(
				'packages/tool-host-cloudflare/src/test-fixtures/pending-start-vault-front-entrypoint.ts',
			),
		]);
		return { vault, vaultSeed, portal, portalWait, vaultFront };
	})();
	return bundled;
}

const proofResultSchema = z.object({ result: z.unknown() });

async function startWorkerdLeg(props: StartPortalHostLegProps): Promise<PortalHostLeg> {
	const scripts = await workerScripts();
	const peersAddress = new URL(props.peers.origin).host;
	const peers = { external: { address: peersAddress, http: {} } };
	const base = { modules: true, compatibilityDate: '2026-08-15' };
	const directSocket = [{ host: '127.0.0.1', port: 0 }];
	const converted = convertV4MiniflareOptions({
		workers: [
			{
				...base,
				name: 'vault',
				script: scripts.vault,
				bindings: { MCP_VAULT_KEKS: props.kekRingJson },
				durableObjects: { ORG_VAULT: { className: 'OrgVaultDO', useSQLite: true } },
				serviceBindings: { CENTRAL_MCP: peers },
				// The Vault's own outbound `fetch` (DNS-over-HTTPS and the upstream) reaches the peers
				// through a forwarding worker; the request URL and Host stay as the Vault sent them.
				outboundService: 'vault-outbound',
			},
			{
				...base,
				name: 'vault-outbound',
				script:
					'export default { async fetch(request, env) { return await env.PEERS.fetch(request); } };',
				serviceBindings: { PEERS: peers },
			},
			{
				...base,
				name: 'vault-seed',
				script: scripts.vaultSeed,
				bindings: { MCP_VAULT_KEKS: props.kekRingJson },
				durableObjects: {
					ORG_VAULT: { className: 'OrgVaultDO', scriptName: 'vault', useSQLite: true },
				},
			},
			{
				...base,
				name: 'portal',
				script: scripts.portal,
				serviceBindings: { VAULT_DISPATCH: { name: 'vault', entrypoint: 'VaultDispatch' } },
				unsafeDirectSockets: directSocket,
			},
			{
				...base,
				name: 'vault-front',
				script: scripts.vaultFront,
				serviceBindings: {
					REAL_VAULT: { name: 'vault', entrypoint: 'VaultDispatch' },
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
	const runtime = new Miniflare({
		...converted,
		resourcePersistencePath: props.stateDirectory,
	});
	const [productionUrl, waitUrl] = await Promise.all([
		runtime.unsafeGetDirectURL('portal'),
		runtime.unsafeGetDirectURL('portal-wait'),
	]);
	const seedWorker = await runtime.getWorker('vault-seed');
	async function command(
		orgId: string,
		kind: string,
		commandProps: Record<string, unknown>,
	): Promise<unknown> {
		const response = await seedWorker.fetch('https://vault.invalid/__org-vault', {
			method: 'POST',
			body: JSON.stringify({ orgId, command: { kind, props: commandProps } }),
		});
		const text = await response.text();
		if (response.status !== 200) throw new Error(`seed ${kind} failed: ${text}`);
		return proofResultSchema.parse(JSON.parse(text)).result;
	}
	return {
		name: 'workerd',
		productionOrigin: productionUrl.origin,
		waitOrigin: waitUrl.origin,
		seedCredential: async (seed) => {
			const created = z.object({ ok: z.literal(true), sealedState: z.string() }).parse(
				await command(seed.orgId, 'createOAuthCeremony', {
					ceremonyId: seed.ceremonyId,
					personId: seed.personId,
					connectorId: seed.connectorId,
					accountId: seed.accountId,
					expectedPriorGeneration: 0,
					targetGeneration: 1,
					pkceVerifier: 'synthetic-verifier',
					expiresAtMs: seed.nowMs + 900_000,
					nowMs: seed.nowMs,
				}),
			);
			const ok = z.object({ ok: z.literal(true) });
			ok.parse(
				await command(seed.orgId, 'consumeOAuthCeremony', {
					sealedState: created.sealedState,
					sessionPersonId: seed.personId,
					nowMs: seed.nowMs,
				}),
			);
			ok.parse(
				await command(seed.orgId, 'stageOAuthCeremonyResult', {
					ceremonyId: seed.ceremonyId,
					material: seed.material,
				}),
			);
			ok.parse(
				await command(seed.orgId, 'promoteOAuthCeremonyResult', {
					ceremonyId: seed.ceremonyId,
					nowMs: seed.nowMs,
				}),
			);
		},
		close: async () => {
			await runtime.dispose();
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
	const parsedRing = parseVaultKekRing(props.kekRingJson);
	if (!parsedRing.ok) throw new Error(parsedRing.reason);
	const keyRing = parsedRing.keyRing;
	const vault = createNodeVaultDispatch({
		vaultDirectory: props.stateDirectory,
		kekRingJson: props.kekRingJson,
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
			// Seed the same per-org file the Node host serves, through the Vault lifecycle store.
			const database = openNodeVaultSqliteDatabase({
				filePath: nodeOrgVaultFilePath(props.stateDirectory, seed.orgId),
			});
			try {
				await seedThroughSession(
					createOrgVaultSession({
						orgId: seed.orgId,
						keyRing,
						transactions: database.transactions,
					}),
					seed,
				);
			} finally {
				database.close();
			}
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
	const boot = await session.ensureBooted(seed.nowMs);
	if (!boot.ok) throw new Error(`boot refused: ${boot.reason}`);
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
