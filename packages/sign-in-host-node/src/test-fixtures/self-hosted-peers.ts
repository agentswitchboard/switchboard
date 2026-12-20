import { chmod } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { text } from 'node:stream/consumers';

import { expect } from 'vitest';

import { showNoticeView } from '../../../composer-proxy/src/eval/golden-intent-builders.js';
import { createControlledCentralProvisioning } from '../../../sign-in-test-support/src/test-fixtures/controlled-central-provisioning.js';
import { encodeProviderWireEnvelope } from '../../../switchboard-auth-ui/dist/catalog.js';
import { openNodeOrgVaultDirectory } from '../../../tool-host-node/src/mcp-portal-server/node-org-vault-directory.js';
import { oidcSigningKey } from '../../../tool-host-node/src/test-fixtures/oidc-signing-key.js';
import { centralAccountRequestSchema } from '../../../tool-vault-core/dist/index.js';
import {
	armedDispatchFor,
	createControlledCentral,
	startLocalUpstream,
} from '../../../tool-vault-core/src/vault-portal-dispatch-test-fixture.js';
import {
	syntheticRootKeyRing,
	syntheticUuidV7,
	connectorLinear,
	accountLinear,
	alice,
} from '../../../tool-vault-core/src/vault-store-test-fixture.js';

export const workspaceId = syntheticUuidV7(13);
export const ring = syntheticRootKeyRing(1);
export const vaultEnvironment = 'node-test';
const provider = 'https://identity.example.invalid';
const upstreamHost = 'api.linear.example';
export const apiKey = 'synthetic-composer-key';

export async function listen(
	server: Server,
	resources: AsyncDisposableStack,
	socket?: string,
): Promise<number> {
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		if (socket) server.listen(socket, resolve);
		else server.listen(0, '127.0.0.1', resolve);
	});
	resources.defer(
		async () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	);
	const address = server.address();
	if (socket) {
		await chmod(socket, 0o600);
		return 0;
	}
	if (!address || typeof address === 'string') throw new Error('No port');
	return address.port;
}

export async function startCentralStandIn(
	socket: string,
	resources: AsyncDisposableStack,
): Promise<ReturnType<typeof createControlledCentral>> {
	// Sign-in's actual /internal/organization-* contracts and /internal/mcp-portal. No Tokio here.
	const central = createControlledCentral();
	const provisioning = createControlledCentralProvisioning();
	provisioning.replyWith('provisioned');
	const server = createServer((req, res) => {
		void (async () => {
			const body = await text(req);
			const payload: unknown = JSON.parse(body);
			res.setHeader('content-type', 'application/json');
			if (req.url?.startsWith('/internal/organization-')) {
				const reply = await provisioning.fetch(
					new Request('http://central.invalid' + req.url, {
						method: req.method ?? 'POST',
						headers: { 'content-type': 'application/json' },
						body,
					}),
				);
				res.writeHead(reply.status).end(await reply.text());
				return;
			}
			if (
				req.url !== '/internal/mcp-portal' ||
				req.headers['x-central-entry'] !== 'private-mcp-portal'
			) {
				res.writeHead(404).end();
				return;
			}
			const activation = centralAccountRequestSchema.safeParse(payload);
			if (activation.success && activation.data.call.operation === 'activateAccount') {
				res.end(
					JSON.stringify({
						result: 'accountActivated',
						accountId: activation.data.call.accountId,
						accountGeneration: 1,
						alreadyActivated: false,
					}),
				);
				return;
			}
			const reply = await central.fetchCentral(
				new Request('http://central.invalid/internal/mcp-portal', {
					method: 'POST',
					headers: { 'x-central-entry': 'private-mcp-portal' },
					body,
				}),
			);
			res.writeHead(reply.status).end(await reply.text());
		})().catch(() => res.writeHead(400).end());
	});
	await listen(server, resources, socket);
	return central;
}

export async function beginCeremony(
	directory: string,
	orgId: string,
	central: ReturnType<typeof createControlledCentral>,
): Promise<{ state: string; sessionPersonId: string; redirectUri: string; code: string }> {
	const vaults = openNodeOrgVaultDirectory({ directory, rootKeyRing: ring, vaultEnvironment });
	try {
		const vault = vaults.sessionFor(orgId);
		if (!vault) throw new Error('Expected organization');
		const nowMs = Date.now();
		expect(
			await vault.store.saveOAuthClient({
				nowMs,
				client: {
					clientConfigId: syntheticUuidV7(701),
					connectorId: connectorLinear,
					clientMode: 'platform_app',
					allowedHosts: [upstreamHost],
					issuerUrl: provider,
					tokenEndpointUrl: provider + '/token',
					clientId: 'fixture-client',
					clientSecret: null,
				},
			}),
		).toEqual({ ok: true });
		const started = await vault.store.createOAuthCeremony({
			ceremonyId: syntheticUuidV7(702),
			accountId: accountLinear,
			personId: alice,
			connectorId: connectorLinear,
			expectedPriorGeneration: 0,
			targetGeneration: 1,
			pkceVerifier: 'a'.repeat(64),
			nowMs,
			expiresAtMs: nowMs + 60000,
		});
		if (!started.ok) throw new Error(started.reason);
		const armed = await armedDispatchFor(
			{
				workspaceId,
				attachmentId: syntheticUuidV7(17),
				accountId: accountLinear,
				accountGeneration: 1,
				connectorUrl: 'https://' + upstreamHost + '/mcp',
				toolName: 'create_issue',
				canonicalArguments: { title: 'Bug' },
				backendKind: 'remote_mcp',
			},
			{
				orgId,
				operationId: syntheticUuidV7(18),
				dispatchLeaseId: syntheticUuidV7(118),
				allowedHosts: [upstreamHost],
			},
		);
		central.startResponder = () => ({
			...armed,
			dispatch: { ...armed.dispatch, armedDeadline: new Date(Date.now() + 60000).toISOString() },
		});
		return {
			state: started.sealedState,
			sessionPersonId: alice,
			code: 'fixture-code',
			redirectUri: 'https://localhost:9000/oauth/connectors/callback',
		};
	} finally {
		vaults.close();
	}
}

export async function startProviderPeers(resources: AsyncDisposableStack): Promise<{
	upstream: Awaited<ReturnType<typeof startLocalUpstream>>;
	identityPort: number;
	composeOrigin: string;
	finish: () => void;
}> {
	const upstream = await startLocalUpstream();
	resources.defer(() => upstream.close());
	const key = oidcSigningKey('EdDSA');
	const identityPort = await listen(
		createServer((req, res) => {
			req.resume();
			res.setHeader('content-type', 'application/json');
			if (req.url === '/token')
				res.end(
					JSON.stringify({
						id_token: key.issue({
							iss: provider,
							sub: 'verified-subject',
							aud: 'fixture-client',
							exp: Math.floor(Date.now() / 1000) + 300,
						}),
						access_token: 'fixture-access',
						token_type: 'Bearer',
						scope: 'issues:write',
						expires_in: 3600,
					}),
				);
			else if (req.url === '/.well-known/openid-configuration')
				res.end(JSON.stringify({ issuer: provider, jwks_uri: provider + '/keys' }));
			else if (req.url === '/keys') res.end(JSON.stringify({ keys: [key.jwk] }));
			else res.writeHead(404).end();
		}),
		resources,
	);
	const barrier = Promise.withResolvers<void>();
	const composePort = await listen(
		createServer((req, res) => {
			req.resume();
			if (req.headers.authorization !== 'Bearer ' + apiKey || req.headers.cookie) {
				res.writeHead(403).end();
				return;
			}
			const content = JSON.stringify(
				encodeProviderWireEnvelope(showNoticeView('Smoke reply', 'info', 'Ready', 'Smoke detail')),
			);
			res.writeHead(200, { 'content-type': 'text/event-stream' });
			res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
			void barrier.promise.then(() => res.end('data: [DONE]\n\n'));
		}),
		resources,
	);
	return {
		upstream,
		identityPort,
		composeOrigin: 'http://127.0.0.1:' + composePort,
		finish: barrier.resolve,
	};
}
