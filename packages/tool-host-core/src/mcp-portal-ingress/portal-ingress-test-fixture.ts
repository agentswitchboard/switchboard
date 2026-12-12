import type {
	VaultDispatchPort,
	VaultEvaluateAndStartRequest,
	VaultEvaluateAndStartResult,
	VaultListToolsRequest,
	VaultListToolsResult,
	VaultPollDecisionRequest,
} from '#tool-host-core/mcp-portal-ingress/vault-dispatch-port';
import type {
	ApprovalPollDecision,
	ApprovalWaitClock,
} from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';

interface PendingSleep {
	readonly targetMs: number;
	readonly wake: (outcome: 'elapsed' | 'aborted') => void;
}

async function yieldToSettledWork(remainingTurns: number): Promise<void> {
	if (remainingTurns === 0) return;
	await Promise.resolve();
	await yieldToSettledWork(remainingTurns - 1);
}

/**
 * Hand-driven time: a sleep resolves only when the test advances past its target. `nextSleep()`
 * is a barrier: once already-answered in-process work settles, it resolves with the earliest
 * sleep still outstanding (a sleep cancelled by a poll answer no longer counts).
 */
export class ManualApprovalClock implements ApprovalWaitClock {
	private currentMs: number;
	private pendingSleeps: PendingSleep[] = [];
	private registrationWaiters: (() => void)[] = [];

	constructor(startMs: number) {
		this.currentMs = startMs;
	}

	nowMs(): number {
		return this.currentMs;
	}

	sleepUntil(targetMs: number, signal: AbortSignal): Promise<'elapsed' | 'aborted'> {
		if (signal.aborted) return Promise.resolve('aborted');
		return new Promise((resolve) => {
			const sleep: PendingSleep = { targetMs, wake: resolve };
			this.pendingSleeps.push(sleep);
			signal.addEventListener(
				'abort',
				() => {
					this.pendingSleeps = this.pendingSleeps.filter((pending) => pending !== sleep);
					resolve('aborted');
				},
				{ once: true },
			);
			for (const waiter of this.registrationWaiters.splice(0)) waiter();
		});
	}

	async nextSleep(): Promise<number> {
		await yieldToSettledWork(20);
		const targets = this.pendingSleeps.map((sleep) => sleep.targetMs);
		if (targets.length > 0) return Math.min(...targets);
		await new Promise<void>((resolve) => {
			this.registrationWaiters.push(resolve);
		});
		return await this.nextSleep();
	}

	advanceTo(targetMs: number): void {
		this.currentMs = Math.max(this.currentMs, targetMs);
		const due = this.pendingSleeps.filter((sleep) => sleep.targetMs <= this.currentMs);
		this.pendingSleeps = this.pendingSleeps.filter((sleep) => sleep.targetMs > this.currentMs);
		for (const sleep of due) sleep.wake('elapsed');
	}
}

/** A Vault port that records every call and answers from test-set responders. */
export interface RecordingVaultPort extends VaultDispatchPort {
	readonly listCalls: VaultListToolsRequest[];
	readonly startCalls: VaultEvaluateAndStartRequest[];
	readonly pollCalls: VaultPollDecisionRequest[];
	listResponder: () => VaultListToolsResult;
	startResponder: () => VaultEvaluateAndStartResult;
	pollResponder: () => ApprovalPollDecision;
}

export function createRecordingVaultPort(): RecordingVaultPort {
	const port: RecordingVaultPort = {
		listCalls: [],
		startCalls: [],
		pollCalls: [],
		listResponder: () => ({ kind: 'listed', tools: [] }),
		startResponder: () => ({ kind: 'refused', code: 'unauthenticated', message: 'unset' }),
		pollResponder: () => ({ decision: 'pending' }),
		listTools: async (request) => {
			port.listCalls.push(request);
			return port.listResponder();
		},
		evaluateAndStart: async (request) => {
			port.startCalls.push(request);
			return port.startResponder();
		},
		pollDecision: async (request) => {
			port.pollCalls.push(request);
			return port.pollResponder();
		},
	};
	return port;
}

export const modernProtocolVersion = '2026-07-28';

/** One stateless MCP `2026-07-28` request, as a modern client sends it. */
export function modernMcpRequest(props: {
	readonly origin: string;
	readonly workspaceId: string;
	readonly method: string;
	readonly params?: Readonly<Record<string, unknown>>;
	readonly bearerToken?: string;
	readonly query?: string;
	readonly id?: string | number;
	readonly protocolVersion?: string;
	readonly signal?: AbortSignal;
}): Request {
	const params = props.params ?? {};
	const name = params['name'];
	const protocolVersion = props.protocolVersion ?? modernProtocolVersion;
	return new Request(`${props.origin}/workspaces/${props.workspaceId}/mcp${props.query ?? ''}`, {
		method: 'POST',
		...(props.signal === undefined ? {} : { signal: props.signal }),
		headers: {
			...(props.bearerToken === undefined ? {} : { authorization: `Bearer ${props.bearerToken}` }),
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			'MCP-Protocol-Version': protocolVersion,
			'Mcp-Method': props.method,
			...(typeof name === 'string' ? { 'Mcp-Name': name } : {}),
		},
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: props.id ?? 'portal-call',
			method: props.method,
			params: {
				...params,
				_meta: {
					'io.modelcontextprotocol/protocolVersion': protocolVersion,
					'io.modelcontextprotocol/clientCapabilities': {},
					...(typeof params['_meta'] === 'object' ? params['_meta'] : {}),
				},
			},
		}),
	});
}

/** The legacy 2025 initialize handshake a pre-2026-07-28 client opens with. */
export function legacyInitializeRequest(props: {
	readonly origin: string;
	readonly workspaceId: string;
	readonly bearerToken: string;
}): Request {
	return new Request(`${props.origin}/workspaces/${props.workspaceId}/mcp`, {
		method: 'POST',
		headers: {
			authorization: `Bearer ${props.bearerToken}`,
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
		},
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {
				protocolVersion: '2025-11-25',
				capabilities: {},
				clientInfo: { name: 'legacy-client', version: '1' },
			},
		}),
	});
}

/** Reads one SSE or JSON response body frame by frame as bytes arrive. */
export function sseFrameReader(response: Response): {
	next(): Promise<unknown>;
	cancel(): Promise<void>;
} {
	const body = response.body;
	if (body === null) throw new Error('response has no body');
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffered = '';
	const queued: unknown[] = [];
	const isEventStream = (response.headers.get('content-type') ?? '').includes('text/event-stream');
	async function fill(): Promise<void> {
		const chunk = await reader.read();
		if (chunk.done) {
			if (!isEventStream && buffered.trim().length > 0) {
				queued.push(JSON.parse(buffered));
				buffered = '';
				return;
			}
			throw new Error('stream ended before the next frame');
		}
		buffered += decoder.decode(chunk.value, { stream: true });
		if (!isEventStream) return;
		const events = buffered.split('\n\n');
		buffered = events.pop() ?? '';
		for (const event of events) {
			const data = event
				.split('\n')
				.filter((line) => line.startsWith('data:'))
				.map((line) => line.slice('data:'.length).trimStart())
				.join('\n');
			if (data.length > 0) queued.push(JSON.parse(data));
		}
	}
	const next = async (): Promise<unknown> => {
		if (queued.length > 0) return queued.shift();
		// Frames arrive in order; each read waits for the previous one.
		await fill();
		return await next();
	};
	return {
		next,
		cancel: async () => {
			await reader.cancel();
		},
	};
}
