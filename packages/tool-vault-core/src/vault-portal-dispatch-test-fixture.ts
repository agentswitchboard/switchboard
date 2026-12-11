import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
	computeCanonicalIntentDigest,
	type CanonicalIntent,
} from '#tool-vault-core/canonical-intent-digest';
import {
	centralEntryHeaderName,
	centralPortalRpcRequestSchema,
	type CentralPollDecision,
	type CentralPortalRpcRequest,
	type CentralSettleResult,
} from '#tool-vault-core/central-portal-rpc-contracts';
import type { VaultCredentialMaterial } from '#tool-vault-core/vault-credential-payload';
import type { VaultLifecycleStore } from '#tool-vault-core/vault-lifecycle-store';

/**
 * Controlled peers for Vault dispatch proofs. Central is a controlled peer (the `DEL-MP-1a`
 * private RPC is not built in this repository): it records every request it receives and
 * answers from test-set responders. The upstream is a real local HTTP server.
 */
export interface ControlledCentral {
	readonly requests: {
		readonly path: string;
		readonly entry: string | null;
		readonly body: CentralPortalRpcRequest;
	}[];
	pollResponder: (
		request: Extract<CentralPortalRpcRequest, { method: 'PollDecision' }>,
	) => CentralPollDecision;
	settleResponder: (
		request: Extract<CentralPortalRpcRequest, { method: 'Settle' }>,
	) => CentralSettleResult;
	readonly fetchCentral: (request: Request) => Promise<Response>;
}

export function createControlledCentral(): ControlledCentral {
	const central: ControlledCentral = {
		requests: [],
		pollResponder: () => ({ decision: 'pending' }),
		settleResponder: (request) => ({
			settle: 'settled',
			state: request.outcome.kind === 'completed' ? 'completed' : 'ambiguous',
		}),
		fetchCentral: async (request) => {
			const body = centralPortalRpcRequestSchema.parse(await request.json());
			central.requests.push({
				path: new URL(request.url).pathname,
				entry: request.headers.get(centralEntryHeaderName),
				body,
			});
			return Response.json(
				body.method === 'PollDecision'
					? central.pollResponder(body)
					: central.settleResponder(body),
			);
		},
	};
	return central;
}

export interface RecordedUpstreamRequest {
	readonly path: string;
	readonly authorization: string | undefined;
	readonly body: string;
}

export interface LocalUpstream {
	readonly origin: string;
	readonly requests: RecordedUpstreamRequest[];
	/** Resolves when a request reaches `/hang`; that request never answers until close. */
	readonly hangReached: Promise<void>;
	close(): Promise<void>;
}

async function readRequestBody(request: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
	}
	return Buffer.concat(chunks).toString('utf8');
}

/** `/mcp` answers the JSON-RPC id it received; `/redirect`, `/oversized` and `/hang` misbehave. */
export async function startLocalUpstream(): Promise<LocalUpstream> {
	const requests: RecordedUpstreamRequest[] = [];
	const held: ServerResponse[] = [];
	let announceHang: () => void = () => undefined;
	const hangReached = new Promise<void>((resolve) => {
		announceHang = resolve;
	});
	const server: Server = createServer((request, response) => {
		void readRequestBody(request).then((body) => {
			const path = request.url ?? '/';
			requests.push({ path, authorization: request.headers.authorization, body });
			const id: unknown = JSON.parse(body).id;
			switch (path) {
				case '/mcp':
					response.writeHead(200, { 'content-type': 'application/json' });
					response.end(
						JSON.stringify({
							jsonrpc: '2.0',
							id,
							result: { content: [{ type: 'text', text: 'created LIN-7' }] },
						}),
					);
					return;
				case '/redirect':
					response.writeHead(302, { location: 'https://attacker.example/steal' });
					response.end();
					return;
				case '/oversized':
					response.writeHead(200, { 'content-type': 'application/json' });
					response.end(Buffer.alloc(256 * 1024 + 1, 0x61));
					return;
				case '/hang':
					held.push(response);
					response.writeHead(200, { 'content-type': 'application/json' });
					response.flushHeaders();
					announceHang();
					return;
				default:
					response.writeHead(404);
					response.end();
			}
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve);
	});
	const address: AddressInfo | string | null = server.address();
	if (address === null || typeof address === 'string') throw new Error('upstream did not bind');
	return {
		origin: `http://127.0.0.1:${String(address.port)}`,
		requests,
		hangReached,
		close: async () => {
			for (const response of held) response.destroy();
			server.closeAllConnections();
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
		},
	};
}

/** Builds Central's armed answer for `intent`, with the digest Central would compute. */
export async function armedDispatchFor(
	intent: CanonicalIntent,
	props: { readonly dispatchLeaseId: string; readonly allowedHosts: readonly string[] },
): Promise<Extract<CentralPollDecision, { decision: 'armed' }>> {
	return {
		decision: 'armed',
		dispatchLeaseId: props.dispatchLeaseId,
		intentDigest: await computeCanonicalIntentDigest(intent),
		canonicalInvocation: intent,
		accountGeneration: intent.accountGeneration,
		allowedHosts: [...props.allowedHosts],
	};
}

/** Seeds an active credential through the supported ceremony saga, as `DEL-MP-2` will. */
export async function seedCredentialThroughCeremony(
	store: VaultLifecycleStore,
	props: {
		readonly ceremonyId: string;
		readonly personId: string;
		readonly connectorId: string;
		readonly accountId: string;
		readonly targetGeneration: number;
		readonly material: VaultCredentialMaterial;
		readonly nowMs: number;
	},
): Promise<void> {
	const created = await store.createOAuthCeremony({
		ceremonyId: props.ceremonyId,
		personId: props.personId,
		connectorId: props.connectorId,
		accountId: props.accountId,
		expectedPriorGeneration: props.targetGeneration - 1,
		targetGeneration: props.targetGeneration,
		pkceVerifier: 'synthetic-pkce-verifier',
		expiresAtMs: props.nowMs + 900_000,
		nowMs: props.nowMs,
	});
	if (!created.ok) throw new Error(`ceremony not created: ${created.reason}`);
	const consumed = await store.consumeOAuthCeremony({
		sealedState: created.sealedState,
		sessionPersonId: props.personId,
		nowMs: props.nowMs,
	});
	if (!consumed.ok) throw new Error(`ceremony not consumed: ${consumed.reason}`);
	const staged = await store.stageOAuthCeremonyResult({
		ceremonyId: props.ceremonyId,
		material: props.material,
	});
	if (!staged.ok) throw new Error(`ceremony not staged: ${staged.reason}`);
	const promoted = await store.promoteOAuthCeremonyResult({
		ceremonyId: props.ceremonyId,
		nowMs: props.nowMs,
	});
	if (!promoted.ok || promoted.outcome !== 'promoted') throw new Error('ceremony not promoted');
}
