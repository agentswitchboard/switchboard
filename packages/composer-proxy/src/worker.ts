import { ComposerTaskRequestSchema } from '@agent-collaboration/switchboard-auth-ui/catalog';
import { z } from 'zod';

import { readComposeRequestBody } from './compose-request-body.js';
import {
	openValidatedComposerStreamFromUpstream,
	type ComposerProxyEnv,
	type FetchLike,
} from './upstream-client.js';

z.config({ jitless: true });

export const COMPOSER_PROXY_INTERNAL_HOSTNAME = 'composer-proxy.internal';

export interface ComposerProxyHandlerDeps {
	readonly fetchImpl?: FetchLike;
}

function jsonErrorResponse(
	status: number,
	code: string,
	message: string,
	extraHeaders?: Readonly<Record<string, string>>,
): Response {
	const headers = new Headers(extraHeaders);
	headers.set('content-type', 'application/json; charset=utf-8');
	headers.set('cache-control', 'no-store');
	return new Response(JSON.stringify({ error: code, message }), {
		status,
		headers,
	});
}

/**
 * Portable stateless handler for `POST /compose`.
 * Holds zero session, database, signing key, or user credential authority.
 * Streams validated typed NDJSON frames (`application/x-ndjson`) progressively as sections arrive.
 */
export async function handleComposerProxyRequest(
	request: Request,
	env: ComposerProxyEnv,
	deps: ComposerProxyHandlerDeps = {},
): Promise<Response> {
	const url = new URL(request.url);
	if (url.hostname !== COMPOSER_PROXY_INTERNAL_HOSTNAME || url.pathname !== '/compose') {
		return jsonErrorResponse(404, 'not-found', 'Composer proxy only serves POST /compose.');
	}
	if (request.method !== 'POST') {
		return jsonErrorResponse(405, 'method-not-allowed', 'Use POST /compose.', {
			allow: 'POST',
		});
	}

	const result = await readComposeRequestBody(request);
	if (!result.ok) return jsonErrorResponse(result.status, result.code, result.message);

	const parsed = ComposerTaskRequestSchema.safeParse(result.body);
	if (!parsed.success) {
		return jsonErrorResponse(
			400,
			'invalid-request',
			'Send a task request with location and task. ' +
				parsed.error.issues
					.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
					.join('; '),
		);
	}

	const apiKey = env.OPENROUTER_API_KEY?.trim() ?? '';
	if (apiKey.length === 0) {
		return jsonErrorResponse(
			503,
			'upstream-not-configured',
			'OPENROUTER_API_KEY is not configured for composer-proxy.',
		);
	}

	const opened = await openValidatedComposerStreamFromUpstream({
		request: parsed.data,
		env,
		...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
		signal: request.signal,
	});

	if (!opened.ok) {
		return jsonErrorResponse(opened.status, opened.code, opened.message);
	}

	return new Response(opened.stream, {
		status: 200,
		headers: {
			'content-type': 'application/x-ndjson; charset=utf-8',
			'cache-control': 'no-store',
		},
	});
}

export interface ComposerProxyWorker {
	readonly fetch: (request: Request, env: ComposerProxyEnv) => Promise<Response>;
}

const composerProxyWorker: ComposerProxyWorker = {
	async fetch(request: Request, env: ComposerProxyEnv): Promise<Response> {
		return await handleComposerProxyRequest(request, env);
	},
};

export default composerProxyWorker;
