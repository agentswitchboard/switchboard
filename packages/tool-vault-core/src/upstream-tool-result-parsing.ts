import { z } from 'zod';

import type { CanonicalJsonValue } from '#tool-vault-core/canonical-intent-digest';
import { decodeUtf8 } from '#tool-vault-core/vault-byte-encoding';

/**
 * Reads the upstream MCP server's answer to Vault's outbound `tools/call` (already bounded at
 * 256 KB by the outbound guard). The answer is a JSON-RPC response either as a JSON body or as
 * the `data:` of one SSE event; a JSON-RPC error becomes an error tool result. Anything else
 * (non-2xx, wrong id, malformed body) is `unreadable`: the call was dispatched but its outcome
 * is unknown, so the caller settles it as ambiguous and never retries.
 */
export type UpstreamToolResultJson = { readonly [key: string]: CanonicalJsonValue };

export type ParsedUpstreamToolResult =
	| { readonly ok: true; readonly result: UpstreamToolResultJson }
	| { readonly ok: false; readonly reason: 'upstream_status' | 'upstream_unreadable' };

const jsonValueSchema: z.ZodType<CanonicalJsonValue> = z.lazy(() =>
	z.union([
		z.null(),
		z.boolean(),
		z.number(),
		z.string(),
		z.array(jsonValueSchema),
		z.record(z.string(), jsonValueSchema),
	]),
);

const jsonRpcResponseSchema = z.union([
	z.object({
		jsonrpc: z.literal('2.0'),
		id: z.union([z.string(), z.number()]),
		result: z.record(z.string(), jsonValueSchema),
	}),
	z.object({
		jsonrpc: z.literal('2.0'),
		id: z.union([z.string(), z.number()]),
		error: z.object({ code: z.number().int(), message: z.string() }),
	}),
]);

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function responseCandidates(contentType: string | null, text: string): readonly unknown[] {
	if ((contentType ?? '').toLowerCase().includes('text/event-stream')) {
		return text
			.split(/\r?\n\r?\n/u)
			.map((event) =>
				event
					.split(/\r?\n/u)
					.filter((line) => line.startsWith('data:'))
					.map((line) => line.slice('data:'.length).trimStart())
					.join('\n'),
			)
			.filter((data) => data.length > 0)
			.map((data) => parseJson(data));
	}
	return [parseJson(text)];
}

export function parseUpstreamToolResult(props: {
	readonly status: number;
	readonly contentType: string | null;
	readonly body: Uint8Array;
	readonly requestId: string;
}): ParsedUpstreamToolResult {
	if (props.status < 200 || props.status >= 300) {
		return { ok: false, reason: 'upstream_status' };
	}
	const text = decodeUtf8(props.body);
	if (text === null) {
		return { ok: false, reason: 'upstream_unreadable' };
	}
	for (const candidate of responseCandidates(props.contentType, text)) {
		const parsed = jsonRpcResponseSchema.safeParse(candidate);
		if (!parsed.success || parsed.data.id !== props.requestId) continue;
		if ('result' in parsed.data) {
			return { ok: true, result: parsed.data.result };
		}
		return {
			ok: true,
			result: { content: [{ type: 'text', text: parsed.data.error.message }], isError: true },
		};
	}
	return { ok: false, reason: 'upstream_unreadable' };
}
