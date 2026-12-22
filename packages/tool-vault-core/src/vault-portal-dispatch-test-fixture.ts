import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
	computeCanonicalIntentDigest,
	type CanonicalIntent,
} from '#tool-vault-core/canonical-intent-digest';
import {
	centralCallerRequestSchema,
	centralListToolsReplySchema,
	type CentralCallerRequest,
	type CentralListToolsReply,
	centralEntryHeaderName,
	centralPollDecisionReplySchema,
	centralPortalRequestSchema,
	centralSettleReplySchema,
	type CentralPollDecisionReply,
	type CentralPortalRequest,
	type CentralSettleReply,
} from '#tool-vault-core/central-portal-rpc-contracts';
import type { VaultCredentialMaterial } from '#tool-vault-core/vault-credential-payload';
import type { VaultLifecycleStore } from '#tool-vault-core/vault-lifecycle-store';

/**
 * Controlled peers for Vault dispatch proofs. Central is a controlled peer speaking the merged
 * `DEL-MP-1a` wire (`McpPortalRequest` in, `McpPortalReply` out): it parses every request with
 * the contract schema, records it, and checks each answer against the reply schema before
 * sending it. The upstream is a real local HTTP server.
 */
type PollCall = Extract<CentralPortalRequest['call'], { operation: 'pollDecision' }>;
type SettleCall = Extract<CentralPortalRequest['call'], { operation: 'settleOperation' }>;

export interface CentralPollRequest {
	readonly organizationId: string;
	readonly call: PollCall;
}
export interface CentralSettleCallRequest {
	readonly organizationId: string;
	readonly call: SettleCall;
}

/** Central's `pending` answer for the operation a poll names. */
export function pendingReply(request: CentralPollRequest): CentralPollDecisionReply {
	return {
		result: 'pending',
		operationId: request.call.operationId,
		approvalId: '01900000-0000-7000-8000-0000000a9900',
		centralPollToken: request.call.centralPollToken,
		expiresAt: '2027-01-15T08:00:00Z',
	};
}

export interface ControlledCentral {
	readonly requests: {
		readonly path: string;
		readonly entry: string | null;
		readonly body: CentralPortalRequest | CentralCallerRequest;
	}[];
	listResponder: () => CentralListToolsReply;
	startResponder: () => CentralPollDecisionReply;
	pollResponder: (request: CentralPollRequest) => CentralPollDecisionReply;
	settleResponder: (request: CentralSettleCallRequest) => CentralSettleReply;
	/** Replaceable so a test can answer outside the contract and watch Vault refuse it. */
	fetchCentral: (request: Request) => Promise<Response>;
}

/** Answers one parsed portal request through the responders, validating the reply shape. */
export function answerPortalRequest(
	body: CentralPortalRequest | CentralCallerRequest,
	responders: Pick<
		ControlledCentral,
		'pollResponder' | 'settleResponder' | 'listResponder' | 'startResponder'
	>,
): CentralPollDecisionReply | CentralSettleReply | CentralListToolsReply {
	const { call } = body;
	switch (call.operation) {
		case 'listTools':
			return centralListToolsReplySchema.parse(responders.listResponder());
		case 'evaluateAndStart':
			return centralPollDecisionReplySchema.parse(responders.startResponder());
		case 'pollDecision':
			return centralPollDecisionReplySchema.parse(
				responders.pollResponder({ organizationId: body.organizationId, call }),
			);
		case 'settleOperation':
			return centralSettleReplySchema.parse(
				responders.settleResponder({ organizationId: body.organizationId, call }),
			);
		default: {
			const unhandled: never = call;
			throw new Error(`unhandled portal call ${JSON.stringify(unhandled)}`);
		}
	}
}

export function createControlledCentral(): ControlledCentral {
	const central: ControlledCentral = {
		requests: [],
		listResponder: () => ({ result: 'tools', tools: [] }),
		startResponder: () => ({ result: 'refused', reason: { kind: 'denied' } }),
		pollResponder: pendingReply,
		settleResponder: (request) => ({ result: 'settled', operationId: request.call.operationId }),
		fetchCentral: async (request) => {
			const body = centralPortalRequestSchema
				.or(centralCallerRequestSchema)
				.parse(await request.json());
			central.requests.push({
				path: new URL(request.url).pathname,
				entry: request.headers.get(centralEntryHeaderName),
				body,
			});
			return Response.json(answerPortalRequest(body, central));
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
	const { promise: hangReached, resolve: announceHang } = Promise.withResolvers<void>();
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
export type CentralArmedReply = Extract<CentralPollDecisionReply, { result: 'armed' }>;

/**
 * Central's `armed` reply (`ArmedDispatch`) for `intent`, with the digest Central computes over
 * the stored backend spelling and the backend kind in its camelCase wire spelling.
 */
export async function armedDispatchFor(
	intent: CanonicalIntent,
	props: {
		readonly orgId: string;
		readonly operationId: string;
		readonly dispatchLeaseId: string;
		readonly armedDeadline?: string;
		readonly allowedHosts: readonly string[];
	},
): Promise<CentralArmedReply> {
	return {
		result: 'armed',
		dispatch: {
			orgId: props.orgId,
			workspaceId: intent.workspaceId,
			operationId: props.operationId,
			dispatchLeaseId: props.dispatchLeaseId,
			armedDeadline: props.armedDeadline ?? '2027-01-15T08:01:00Z',
			attachmentId: intent.attachmentId,
			accountId: intent.accountId,
			accountGeneration: intent.accountGeneration,
			connectorUrl: intent.connectorUrl,
			toolName: intent.toolName,
			canonicalArguments: intent.canonicalArguments,
			backendKind: intent.backendKind === 'remote_mcp' ? 'remoteMcp' : 'saasApi',
			intentDigest: await computeCanonicalIntentDigest(intent),
			allowedHosts: [...props.allowedHosts],
		},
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
		nowMs: props.nowMs,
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
