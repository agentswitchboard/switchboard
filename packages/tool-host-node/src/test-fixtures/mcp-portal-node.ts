import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createOrgVaultSession } from '@agent-collaboration/tool-vault-core';
import { openNodeVaultSqliteDatabase } from '@agent-collaboration/tool-vault-core/node-sqlite';
import { expect } from 'vitest';

import {
	createNodeVaultDispatch,
	nodeOrgVaultFilePath,
	startMcpPortalNodeServer,
} from '#node-host/mcp-portal-server/index';

import { postPortalRequest } from '../../../tool-host-cloudflare/src/mcp-portal-worker/mcp-portal-wire-test-fixture.js';
import {
	createControlledCentral,
	seedCredentialThroughCeremony,
	startLocalUpstream,
	type ControlledCentral,
} from '../../../tool-vault-core/src/vault-portal-dispatch-test-fixture.js';
import {
	accountLinear,
	alice,
	connectorLinear,
	credentialMaterial,
	syntheticRootKeyRing,
	syntheticUuidV7,
} from '../../../tool-vault-core/src/vault-store-test-fixture.js';

export const workspaceId = syntheticUuidV7(13);
export const name = 'linear__create_issue';
const rootKeyRing = syntheticRootKeyRing(1);
const vaultEnvironment = 'node-test';
export const host = 'api.linear.example';
export const material = credentialMaterial('synthetic-upstream-token', {
	grantedScopes: ['issues:write'],
});

async function seedVault(directory: string, orgId: string, nowMs: number): Promise<void> {
	const db = openNodeVaultSqliteDatabase({ filePath: nodeOrgVaultFilePath(directory, orgId) });
	try {
		const session = createOrgVaultSession({
			orgId,
			rootKeyRing,
			vaultEnvironment,
			transactions: db.transactions,
		});
		expect(session.store.inspectOrgKeyLifecycle()).toEqual({ state: 'uninitialized' });
		await seedCredentialThroughCeremony(session.store, {
			ceremonyId: syntheticUuidV7(11),
			personId: alice,
			connectorId: connectorLinear,
			accountId: accountLinear,
			targetGeneration: 1,
			material: { ...material, accessExpiresAtMs: nowMs + 3600000 },
			nowMs,
		});
	} finally {
		db.close();
	}
}

async function listenForCentral(
	central: ControlledCentral,
): Promise<{ origin: string; close: () => Promise<void> }> {
	const server = createServer((req, res) => {
		const body: Buffer[] = [];
		req.on('data', (chunk: Buffer) => body.push(chunk));
		req.on('end', () => {
			const request = new Request(new URL(req.url ?? '/', 'http://central.invalid'), {
				method: req.method ?? 'GET',
				headers: { 'x-central-entry': String(req.headers['x-central-entry']) },
				body: Buffer.concat(body),
			});
			void central
				.fetchCentral(request)
				.then(async (response) => {
					res.writeHead(response.status, { 'content-type': 'application/json' });
					res.end(await response.text());
				})
				.catch(() => res.writeHead(500).end());
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	const address = server.address();
	if (address === null || typeof address === 'string') throw new Error('No listener');
	return {
		origin: `http://127.0.0.1:${address.port}`,
		close: async () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			}),
	};
}

export async function startPortalFixture(props: {
	readonly issuer: string;
	readonly orgId: string;
	readonly nowMs: number;
	readonly expiresAt: number;
	readonly cleanup: (close: () => void | Promise<void>) => void;
	readonly jwksFetch?: typeof fetch;
}): Promise<{
	central: ControlledCentral;
	upstream: Awaited<ReturnType<typeof startLocalUpstream>>;
	keyReads: () => number;
	nowMs: () => number;
	call: (bearer: string, method: string, workspace?: string) => Promise<string>;
}> {
	const { issuer, orgId, expiresAt, cleanup } = props;
	const central = createControlledCentral();
	const peer = await listenForCentral(central);
	cleanup(peer.close);
	const upstream = await startLocalUpstream();
	cleanup(() => upstream.close());
	const directory = await mkdtemp(join(tmpdir(), 'portal-node-'));
	cleanup(async () => rm(directory, { recursive: true, force: true }));
	let now = props.nowMs;
	await seedVault(directory, orgId, now);
	let keyReads = 0;
	const vault = createNodeVaultDispatch({
		vaultDirectory: directory,
		rootKeyRingJson: JSON.stringify(rootKeyRing),
		vaultEnvironment,
		central: { kind: 'loopback', origin: peer.origin },
		nowMs: () => now,
		callerAuth: {
			issuer,
			jwksUrl: new URL('/api/auth/jwks', issuer).href,
			jwksFetch: async (url, init) => {
				keyReads += 1;
				return (props.jwksFetch ?? fetch)(url, init);
			},
		},
		outbound: {
			resolveHostAddresses: async () => ['93.184.216.34'],
			fetch: async (url, init) =>
				fetch(new URL(new URL(url).pathname, upstream.origin), {
					method: init.method,
					headers: init.headers,
					body: init.body,
					signal: init.signal,
					redirect: init.redirect,
				}),
		},
	});
	cleanup(() => vault.close());
	const portal = await startMcpPortalNodeServer({
		hostname: '127.0.0.1',
		port: 0,
		vaultDispatch: vault.dispatch,
		clock: {
			nowMs: () => now,
			sleepUntil: async (_target, signal) => {
				if (now < expiresAt * 1000) {
					now = expiresAt * 1000 + 60000;
					return 'elapsed';
				}
				return new Promise<'aborted'>((resolve) =>
					signal.addEventListener('abort', () => resolve('aborted'), { once: true }),
				);
			},
		},
	});
	cleanup(() => portal.close());
	const call = async (
		bearerToken: string,
		method: string,
		workspace = workspaceId,
	): Promise<string> => {
		const response = await postPortalRequest({
			origin: portal.origin,
			workspaceId: workspace,
			bearerToken,
			method,
			query: '?tools=direct',
			params: method === 'tools/call' ? { name, arguments: { title: 'Bug' } } : {},
		});
		return response.text();
	};
	return { central, upstream, call, keyReads: () => keyReads, nowMs: () => now };
}
