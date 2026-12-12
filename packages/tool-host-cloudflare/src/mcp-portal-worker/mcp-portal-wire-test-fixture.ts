/**
 * Client-side wire helpers for the dual-host Portal proofs: one stateless MCP `2026-07-28`
 * request per call over real HTTP (global `fetch`), and an incremental SSE frame reader.
 */
export const portalProtocolVersion = '2026-07-28';

export interface PortalRequestProps {
	readonly origin: string;
	readonly workspaceId: string;
	readonly method: string;
	readonly params?: Readonly<Record<string, unknown>>;
	readonly bearerToken: string;
	readonly query?: string;
	readonly id?: string;
	readonly signal?: AbortSignal;
}

export async function postPortalRequest(props: PortalRequestProps): Promise<Response> {
	const params = props.params ?? {};
	const name = params['name'];
	const meta = params['_meta'];
	return await fetch(`${props.origin}/workspaces/${props.workspaceId}/mcp${props.query ?? ''}`, {
		method: 'POST',
		...(props.signal === undefined ? {} : { signal: props.signal }),
		headers: {
			authorization: `Bearer ${props.bearerToken}`,
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			'MCP-Protocol-Version': portalProtocolVersion,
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
					'io.modelcontextprotocol/protocolVersion': portalProtocolVersion,
					'io.modelcontextprotocol/clientCapabilities': {},
					...(typeof meta === 'object' && meta !== null ? meta : {}),
				},
			},
		}),
	});
}

export async function postLegacyInitialize(props: {
	readonly origin: string;
	readonly workspaceId: string;
	readonly bearerToken: string;
}): Promise<Response> {
	return await fetch(`${props.origin}/workspaces/${props.workspaceId}/mcp`, {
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

/** Reads SSE (or a single JSON body) frame by frame as bytes arrive on the wire. */
export function portalFrameReader(response: Response): {
	next(): Promise<unknown>;
	cancel(): Promise<void>;
} {
	const body = response.body;
	if (body === null) throw new Error('response has no body');
	const reader = body.getReader();
	const decoder = new TextDecoder();
	const isEventStream = (response.headers.get('content-type') ?? '').includes('text/event-stream');
	let buffered = '';
	const queued: unknown[] = [];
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
