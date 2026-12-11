import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { ApprovalWaitClock } from '@agent-collaboration/tool-host-core';
import {
	centralEntryHeaderName,
	centralPollDecisionReplySchema,
	centralPortalRequestSchema,
	centralSettleReplySchema,
	type CentralPollDecisionReply,
	type CentralPortalRequest,
	type CentralSettleReply,
} from '@agent-collaboration/tool-vault-core';
import { z } from 'zod';

/**
 * The controlled peers both Portal host legs share, as one real Node HTTP server:
 *
 * - `/internal/mcp-portal`: a controlled Central (the `DEL-MP-1a` private RPC is not built here);
 * - `/dns-query`: DNS-over-HTTPS answers for the workerd Vault's pinned-host check;
 * - `/mcp`, `/redirect`, `/oversized`: the upstream MCP server;
 * - `/start`: the planned pending start for the composed approval-wait proof;
 * - `/sleep`: the shared approval-wait clock, long-polled by the workerd Portal.
 *
 * Every request is recorded, so tests compare effects (Central calls, upstream calls, bearer
 * headers) across legs instead of trusting either leg's own report.
 */
interface PendingSleep {
	readonly targetMs: number;
	readonly wake: (nowMs: number) => void;
}

/**
 * One clock for both legs: in-process sleeps (Node) and long-polled sleeps (workerd). Every
 * registration and removal is a change other barriers can wait on.
 */
export class ControlledApprovalClock implements ApprovalWaitClock {
	private currentMs: number;
	private pending = new Set<PendingSleep>();
	private changeWaiters: (() => void)[] = [];
	/** How many sleeps have ever been registered; a fresh registration moves it forward. */
	registrations = 0;

	constructor(startMs: number) {
		this.currentMs = startMs;
	}

	notifyChange(): void {
		for (const waiter of this.changeWaiters.splice(0)) waiter();
	}

	async waitForChange(): Promise<void> {
		await new Promise<void>((resolve) => {
			this.changeWaiters.push(resolve);
		});
	}

	get pendingCount(): number {
		return this.pending.size;
	}

	private remove(sleep: PendingSleep): void {
		this.pending.delete(sleep);
		this.notifyChange();
	}

	/** Resolves once no sleep is outstanding: every wait has ended or been cancelled. */
	async drained(): Promise<void> {
		if (this.pending.size === 0) return;
		await this.waitForChange();
		await this.drained();
	}

	nowMs(): number {
		return this.currentMs;
	}

	register(targetMs: number, wake: (nowMs: number) => void): () => void {
		this.registrations += 1;
		if (targetMs <= this.currentMs) {
			wake(this.currentMs);
			this.notifyChange();
			return () => undefined;
		}
		const sleep: PendingSleep = { targetMs, wake };
		this.pending.add(sleep);
		this.notifyChange();
		return () => {
			this.remove(sleep);
		};
	}

	sleepUntil(targetMs: number, signal: AbortSignal): Promise<'elapsed' | 'aborted'> {
		if (signal.aborted) return Promise.resolve('aborted');
		return new Promise((resolve) => {
			const cancel = this.register(targetMs, () => resolve('elapsed'));
			signal.addEventListener(
				'abort',
				() => {
					cancel();
					resolve('aborted');
				},
				{ once: true },
			);
		});
	}

	/** The earliest outstanding sleep target, or `null` when none is outstanding. */
	earliestTarget(): number | null {
		return this.pending.size === 0
			? null
			: Math.min(...[...this.pending].map((sleep) => sleep.targetMs));
	}

	/** How many times time has moved; each step of a gated wait must see a poll after it. */
	advances = 0;

	advanceTo(targetMs: number): void {
		this.advances += 1;
		this.currentMs = Math.max(this.currentMs, targetMs);
		// Collect first: waking removes entries from the set being iterated.
		const due = [...this.pending].filter((sleep) => sleep.targetMs <= this.currentMs);
		for (const sleep of due) {
			this.remove(sleep);
			sleep.wake(this.currentMs);
		}
	}
}

export interface RecordedUpstreamCall {
	readonly path: string;
	readonly host: string | undefined;
	readonly authorization: string | undefined;
	readonly body: string;
}

type PortalCall = CentralPortalRequest['call'];
export type CentralPollCall = Extract<PortalCall, { operation: 'pollDecision' }>;
export type CentralSettleCall = Extract<PortalCall, { operation: 'settleOperation' }>;

/** Central's `pending` answer (`McpPortalReply::Pending`) for the operation a poll names. */
export function pendingReply(call: CentralPollCall): CentralPollDecisionReply {
	return {
		result: 'pending',
		operationId: call.operationId,
		approvalId: '01900000-0000-7000-8000-0000000a9900',
		centralPollToken: call.centralPollToken,
		expiresAt: '2027-01-15T08:00:00Z',
	};
}

function settledReply(call: CentralSettleCall): CentralSettleReply {
	return { result: 'settled', operationId: call.operationId };
}

export interface ControlledPortalPeers {
	readonly origin: string;
	readonly centralSocketPath: string;
	readonly clock: ControlledApprovalClock;
	readonly centralCalls: {
		readonly entry: string | null;
		readonly body: CentralPortalRequest;
	}[];
	readonly upstreamCalls: RecordedUpstreamCall[];
	readonly startCalls: unknown[];
	pollResponder: (call: CentralPollCall) => CentralPollDecisionReply;
	settleResponder: (call: CentralSettleCall) => CentralSettleReply;
	startPlan: Record<string, unknown>;
	/** Host -> IPv4 answers for the workerd leg's DNS-over-HTTPS check. */
	readonly dnsAnswers: Map<string, readonly string[]>;
	/**
	 * The earliest sleep target, once the system is quiet: no Central request in flight, and the
	 * Portal has registered a fresh sleep since the last poll answer. Advancing only then keeps
	 * the clock from outrunning real I/O on either leg.
	 */
	nextQuietSleep(): Promise<number>;
	reset(): void;
	close(): Promise<void>;
}

async function readBody(request: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
	}
	return Buffer.concat(chunks).toString('utf8');
}

function answerJson(response: ServerResponse, body: unknown, status = 200): void {
	response.writeHead(status, { 'content-type': 'application/json' });
	response.end(JSON.stringify(body));
}

const sleepRequestSchema = z.object({ targetMs: z.number() });

export async function startControlledPortalPeers(props: {
	readonly clockStartMs: number;
	readonly socketDirectory: string;
}): Promise<ControlledPortalPeers> {
	const clock = new ControlledApprovalClock(props.clockStartMs);
	let centralInFlight = 0;
	let lastPollAnswerRegistration = 0;
	let lastPollAnswerAdvance = 0;
	// With poll interval = heartbeat interval, each tick polls once. Time moves again only after
	// that poll was answered and the Portal then registered its next sleep, so the clock can
	// never outrun Central, Vault or socket I/O on either leg.
	const nextQuietSleep = async (): Promise<number> => {
		const target = clock.earliestTarget();
		if (
			centralInFlight === 0 &&
			lastPollAnswerAdvance === clock.advances &&
			clock.registrations > lastPollAnswerRegistration &&
			target !== null
		)
			return target;
		await clock.waitForChange();
		return await nextQuietSleep();
	};
	const peers: ControlledPortalPeers = {
		nextQuietSleep,
		origin: '',
		centralSocketPath: `${props.socketDirectory}/central.sock`,
		clock,
		centralCalls: [],
		upstreamCalls: [],
		startCalls: [],
		pollResponder: pendingReply,
		settleResponder: settledReply,
		startPlan: {},
		dnsAnswers: new Map(),
		reset: () => {
			// A new wait's first step needs only its own first sleep.
			lastPollAnswerAdvance = clock.advances;
			lastPollAnswerRegistration = clock.registrations;
			peers.centralCalls.length = 0;
			peers.upstreamCalls.length = 0;
			peers.startCalls.length = 0;
			peers.pollResponder = pendingReply;
			peers.settleResponder = settledReply;
		},
		close: async () => undefined,
	};

	async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const url = new URL(request.url ?? '/', 'http://peers.invalid');
		if (url.pathname === '/internal/mcp-portal') {
			centralInFlight += 1;
			clock.notifyChange();
			response.on('close', () => {
				centralInFlight -= 1;
				clock.notifyChange();
			});
		}
		const body = request.method === 'GET' ? '' : await readBody(request);
		switch (url.pathname) {
			case '/now':
				answerJson(response, { nowMs: clock.nowMs() });
				return;
			case '/sleep': {
				const { targetMs } = sleepRequestSchema.parse(JSON.parse(body));
				let answered = false;
				const cancel = clock.register(targetMs, (nowMs) => {
					answered = true;
					answerJson(response, { nowMs });
				});
				response.on('close', () => {
					if (!answered) cancel();
				});
				return;
			}
			case '/start':
				peers.startCalls.push(JSON.parse(body));
				answerJson(response, peers.startPlan);
				return;
			case '/internal/mcp-portal': {
				// The merged DEL-MP-1a wire: `McpPortalRequest` in, a schema-checked `McpPortalReply` out.
				const parsed = centralPortalRequestSchema.parse(JSON.parse(body));
				const entry = request.headers[centralEntryHeaderName];
				peers.centralCalls.push({ entry: typeof entry === 'string' ? entry : null, body: parsed });
				const { call } = parsed;
				if (call.operation === 'pollDecision') {
					// A fresh sleep must follow this answer before time may move again.
					lastPollAnswerRegistration = clock.registrations;
					lastPollAnswerAdvance = clock.advances;
					answerJson(response, centralPollDecisionReplySchema.parse(peers.pollResponder(call)));
					return;
				}
				answerJson(response, centralSettleReplySchema.parse(peers.settleResponder(call)));
				return;
			}
			case '/dns-query': {
				const name = url.searchParams.get('name') ?? '';
				const ipv4 = url.searchParams.get('type') === 'A';
				const addresses = ipv4 ? (peers.dnsAnswers.get(name) ?? []) : [];
				answerJson(response, { Status: 0, Answer: addresses.map((data) => ({ type: 1, data })) });
				return;
			}
			default:
				break;
		}
		peers.upstreamCalls.push({
			path: url.pathname,
			host: request.headers.host,
			authorization: request.headers.authorization,
			body,
		});
		const id: unknown = body.length > 0 ? JSON.parse(body).id : null;
		switch (url.pathname) {
			case '/mcp':
				answerJson(response, {
					jsonrpc: '2.0',
					id,
					result: { content: [{ type: 'text', text: 'created LIN-9' }] },
				});
				return;
			case '/redirect':
				response.writeHead(302, { location: 'https://attacker.example/steal' });
				response.end();
				return;
			case '/oversized':
				response.writeHead(200, { 'content-type': 'application/json' });
				response.end(Buffer.alloc(256 * 1024 + 1, 0x61));
				return;
			default:
				answerJson(response, { error: 'not-found' }, 404);
		}
	}

	const listener = (request: IncomingMessage, response: ServerResponse): void => {
		void handle(request, response).catch(() => {
			if (!response.headersSent) answerJson(response, { error: 'peer-failed' }, 500);
		});
	};
	const tcpServer: Server = createServer(listener);
	const socketServer: Server = createServer(listener);
	await new Promise<void>((resolve) => {
		tcpServer.listen(0, '127.0.0.1', resolve);
	});
	await new Promise<void>((resolve) => {
		socketServer.listen(peers.centralSocketPath, resolve);
	});
	const address: AddressInfo | string | null = tcpServer.address();
	if (address === null || typeof address === 'string') throw new Error('peers did not bind');
	const closeServer = async (server: Server): Promise<void> => {
		server.closeAllConnections();
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
		});
	};
	return Object.assign(peers, {
		origin: `http://127.0.0.1:${String(address.port)}`,
		close: async () => {
			await Promise.all([closeServer(tcpServer), closeServer(socketServer)]);
		},
	});
}
