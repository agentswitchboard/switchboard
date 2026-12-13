import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import type { ComposerProxyTarget } from '@agent-collaboration/sign-in-core/better-auth';
import {
	ComposerTaskRequestSchema,
	type ComposerTaskRequest,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import { z } from 'zod';

import { handleComposerProxyRequest } from '../../../composer-proxy/src/worker.js';

// Preserve the entire upstream payload so privacy checks also see unexpected fields.
const providerRequest = z.looseObject({
	messages: z.array(
		z.looseObject({ role: z.enum(['system', 'user', 'assistant']), content: z.unknown() }),
	),
	max_tokens: z.number(),
	stream: z.boolean(),
});
type ProviderRequest = z.infer<typeof providerRequest>;

export interface ModelGate {
	readonly reached: Promise<void>;
	readonly release: () => void;
}

export function modelGate(): ModelGate & { readonly wait: () => Promise<void> } {
	const arrived = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	return {
		reached: arrived.promise,
		release: () => release.resolve(),
		wait: () => {
			arrived.resolve();
			return release.promise;
		},
	};
}

type Chunk = string | ReturnType<typeof modelGate>;
interface Script {
	readonly chunks: readonly Chunk[];
	readonly terminal: boolean;
	readonly finished: () => void;
}

export interface ScriptedModel {
	readonly target: ComposerProxyTarget;
	readonly tasks: readonly ComposerTaskRequest[];
	readonly calls: readonly ProviderRequest[];
	readonly violations: readonly string[];
	readonly enqueue: (chunks: readonly Chunk[], terminal?: boolean) => Promise<void>;
	readonly limitNext: () => void;
	readonly close: () => Promise<void>;
}

/** Only the provider is scripted. A gate holds the next SSE delta until the page has been observed. */
export async function startScriptedModelUpstream(): Promise<ScriptedModel> {
	const scripts: Script[] = [];
	const calls: ProviderRequest[] = [];
	const tasks: ComposerTaskRequest[] = [];
	const violations: string[] = [];
	const gates = new Set<ModelGate>();
	const providerKey = 'local-scripted-provider';
	let limited = false;

	async function respond(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const script = scripts.shift();
		if (!script) {
			violations.push('Unexpected provider request');
			response.writeHead(500).end();
			return;
		}
		const closed = Promise.withResolvers<void>();
		response.once('close', () => closed.resolve());
		try {
			if (request.method !== 'POST' || request.url !== '/chat/completions')
				violations.push('Unexpected provider route');
			if (
				request.headers.cookie !== undefined ||
				request.headers.authorization !== `Bearer ${providerKey}` ||
				request.headers['x-client-only'] !== undefined
			)
				violations.push('Unexpected client credentials at model');
			const bytes: Buffer[] = [];
			for await (const part of request) bytes.push(Buffer.from(part));
			const raw: unknown = JSON.parse(Buffer.concat(bytes).toString('utf8'));
			calls.push(providerRequest.parse(raw));
			response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
			response.flushHeaders();
			for (const chunk of script.chunks) {
				if (typeof chunk !== 'string') {
					await Promise.race([chunk.wait(), closed.promise]);
				} else if (!response.destroyed) {
					const event = JSON.stringify({ choices: [{ delta: { content: chunk } }] });
					response.write(`data: ${event}\n\n`);
				}
			}
			if (!response.destroyed) response.end(script.terminal ? 'data: [DONE]\n\n' : '');
			await closed.promise;
		} finally {
			script.finished();
		}
	}
	const server = createServer((request, response) => {
		void respond(request, response).catch(() => {
			violations.push('Provider request or response failed');
			if (!response.headersSent) response.writeHead(500);
			response.end();
		});
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	if (!address || typeof address === 'string') throw new Error('Expected a loopback listener');
	const env = {
		OPENROUTER_API_KEY: providerKey,
		COMPOSER_UPSTREAM_URL: `http://127.0.0.1:${address.port}/chat/completions`,
	};
	return {
		tasks,
		calls,
		violations,
		target: {
			kind: 'service-binding',
			service: {
				fetch: async (request: Request): Promise<Response> => {
					for (const header of ['cookie', 'authorization', 'x-client-only']) {
						if (request.headers.has(header))
							violations.push(`Unexpected ${header} at composer proxy`);
					}
					tasks.push(ComposerTaskRequestSchema.parse(await request.clone().json()));
					// A controlled proxy refusal exercises the edge's Retry-After forwarding without a real wait.
					if (limited) {
						limited = false;
						return Response.json(
							{ error: 'rate-limited', message: 'Too many requests.' },
							{ status: 429, headers: { 'retry-after': '23' } },
						);
					}
					return handleComposerProxyRequest(request, env);
				},
			},
		},
		enqueue: (chunks, terminal = true) => {
			const settled = Promise.withResolvers<void>();
			for (const chunk of chunks) if (typeof chunk !== 'string') gates.add(chunk);
			scripts.push({ chunks, terminal, finished: () => settled.resolve() });
			return settled.promise;
		},
		limitNext: () => {
			limited = true;
		},
		close: async () => {
			for (const gate of gates) gate.release();
			const closing = once(server, 'close');
			server.close();
			server.closeAllConnections();
			await closing;
		},
	};
}
