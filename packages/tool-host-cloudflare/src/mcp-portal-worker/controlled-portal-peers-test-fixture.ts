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
	/** `advances` when the sleep was registered: which clock tick parked it. */
	readonly registeredAtAdvance: number;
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
		const sleep: PendingSleep = { targetMs, wake, registeredAtAdvance: this.advances };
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

	/** Whether a sleep registered since time last moved is still outstanding: the wait has parked. */
	hasSleepParkedSinceLastAdvance(): boolean {
		return [...this.pending].some((sleep) => sleep.registeredAtAdvance === this.advances);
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
	 * The earliest sleep target, once the system is quiet: no Central request in flight, this
	 * tick's poll answered, and the Portal has registered a fresh future sleep since that answer.
	 * Advancing only then keeps the clock from outrunning real I/O on either leg.
	 */
	nextQuietSleep(): Promise<number>;
	/**
	 * Ends every open `/sleep` long-poll (503) and releases every held poll, so a workerd
	 * runtime is never disposed while it still waits on the peers. Call before closing a leg.
	 */
	abortPendingSleeps(): void;
	/** How many workerd wait requests have ended (their `/wait-alive` sentinel closed). */
	streamCloseCount(): number;
	/** Resolves once the stream-close count passes `previousCount`. */
	waitForStreamCloseAfter(previousCount: number): Promise<void>;
	reset(): void;
	close(): Promise<void>;
}

/** An open `/sleep` long-poll from the workerd Portal. */
interface OpenSleepResponse {
	readonly response: ServerResponse;
	cancel: () => void;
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
	/** Moves on `reset` and `abortPendingSleeps`; a held poll from an older generation is let go. */
	let heldPollGeneration = 0;
	const openSleepResponses = new Set<OpenSleepResponse>();
	/** Open `/wait-alive` sentinels: one per live workerd wait request. */
	const openAliveResponses = new Set<ServerResponse>();
	let streamCloses = 0;
	let streamCloseWaiters: (() => void)[] = [];
	const waitForStreamCloseAfter = async (previousCount: number): Promise<void> => {
		if (streamCloses > previousCount) return;
		await new Promise<void>((resolve) => {
			streamCloseWaiters.push(resolve);
		});
		await waitForStreamCloseAfter(previousCount);
	};

	/*
	 * With poll interval = heartbeat interval, each tick polls once. The Portal polls concurrently
	 * with its schedule: after a tick it parks a "round" sleep while the poll is outstanding, and
	 * only after it has processed the answer does it cancel that sleep and park a fresh one. A
	 * registration counts as fresh only if it follows the answer, so the controlled Central holds
	 * each poll answer until the round sleep is parked (`holdPollUntilPortalParks`). After the
	 * answer, the only registration that can follow is the Portal's post-answer one. Without the
	 * hold, a round sleep parked after Central answered but before the Portal processed the answer
	 * (a workerd `/sleep` in transit, or a late stream pull) passed for fresh; the advance then woke
	 * it with the poll still outstanding, that tick had no poll, and the gate waited forever.
	 */
	const nextQuietSleep = async (): Promise<number> => {
		const target = clock.earliestTarget();
		if (
			centralInFlight === 0 &&
			lastPollAnswerAdvance === clock.advances &&
			clock.registrations > lastPollAnswerRegistration &&
			target !== null &&
			target > clock.nowMs()
		)
			return target;
		await clock.waitForChange();
		return await nextQuietSleep();
	};

	/** The operation the current wait was started for, from the test's start plan. */
	const plannedOperationId = (): unknown => peers.startPlan['operationId'];

	/** Resolves once the Portal parked a sleep this tick, or the hold is released. */
	const holdPollUntilPortalParks = async (isReleased: () => boolean): Promise<void> => {
		if (isReleased() || clock.hasSleepParkedSinceLastAdvance()) return;
		await clock.waitForChange();
		await holdPollUntilPortalParks(isReleased);
	};

	const peers: ControlledPortalPeers = {
		nextQuietSleep,
		abortPendingSleeps: () => {
			heldPollGeneration += 1;
			for (const openSleep of openSleepResponses) {
				openSleepResponses.delete(openSleep);
				openSleep.cancel();
				if (openSleep.response.headersSent) openSleep.response.destroy();
				else answerJson(openSleep.response, { error: 'peers-closing' }, 503);
			}
			for (const aliveResponse of openAliveResponses) {
				openAliveResponses.delete(aliveResponse);
				if (aliveResponse.headersSent) aliveResponse.destroy();
				else answerJson(aliveResponse, { error: 'peers-closing' }, 503);
			}
			clock.notifyChange();
		},
		streamCloseCount: () => streamCloses,
		waitForStreamCloseAfter,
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
			// A poll still held from an earlier test answers now; its wait is already over.
			heldPollGeneration += 1;
			clock.notifyChange();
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
		// Tracked from arrival, so a request the caller abandons while its body is still being read
		// is seen as closed rather than parked afterwards with nobody left to answer.
		let connectionClosed = false;
		response.on('close', () => {
			connectionClosed = true;
		});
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
				// The Portal cancelled this sleep before it could be parked.
				if (connectionClosed) return;
				let answered = false;
				const openSleep: OpenSleepResponse = { response, cancel: () => undefined };
				openSleepResponses.add(openSleep);
				openSleep.cancel = clock.register(targetMs, (nowMs) => {
					answered = true;
					openSleepResponses.delete(openSleep);
					answerJson(response, { nowMs });
				});
				const cancelUnanswered = (): void => {
					openSleepResponses.delete(openSleep);
					if (!answered) openSleep.cancel();
				};
				response.on('close', cancelUnanswered);
				request.on('aborted', cancelUnanswered);
				return;
			}
			case '/wait-alive': {
				// A workerd wait request holds this open for its whole life; the socket closes when
				// workerd ends the request. Any poll still held for that wait is released, so disposal
				// never waits on it.
				let closed = false;
				const markClosed = (): void => {
					if (closed) return;
					closed = true;
					openAliveResponses.delete(response);
					streamCloses += 1;
					heldPollGeneration += 1;
					clock.notifyChange();
					const waiters = streamCloseWaiters;
					streamCloseWaiters = [];
					for (const waiter of waiters) waiter();
				};
				if (connectionClosed) {
					markClosed();
					return;
				}
				openAliveResponses.add(response);
				response.on('close', markClosed);
				request.on('aborted', markClosed);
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
					// A poll for any other operation comes from a wait that already ended (a Vault
					// finishing an in-flight poll after its caller went away). It is answered without
					// moving the gate, which belongs to the current wait. The plan can change while
					// such a poll is held, so staleness is re-checked on every change.
					const isStale = (): boolean => call.operationId !== plannedOperationId();
					const generation = heldPollGeneration;
					await holdPollUntilPortalParks(
						() => connectionClosed || generation !== heldPollGeneration || isStale(),
					);
					if (isStale()) {
						answerJson(response, centralPollDecisionReplySchema.parse(pendingReply(call)));
						return;
					}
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
