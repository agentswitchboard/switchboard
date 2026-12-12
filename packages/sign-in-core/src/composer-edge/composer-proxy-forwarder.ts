import { ComposerTaskRequestSchema } from '@agent-collaboration/switchboard-auth-ui/catalog';
import { z } from 'zod';

z.config({ jitless: true });

export interface ComposerEdgeSession {
	readonly userId: string;
	readonly organizationId?: string;
}

export type ComposerRateLimitDecision =
	| { readonly allowed: true }
	| { readonly allowed: false; readonly retryAfterSeconds: number };

export interface ComposerProxyServiceBinding {
	readonly fetch: (request: Request) => Promise<Response>;
}

export type ComposerProxyUpstream =
	| {
			readonly kind: 'service-binding';
			readonly service: ComposerProxyServiceBinding;
			readonly composeUrl?: string;
	  }
	| {
			readonly kind: 'http';
			readonly upstreamUrl: string;
			readonly fetchImpl: (request: Request) => Promise<Response>;
	  };

export interface ForwardComposeRequestOptions {
	readonly request: Request;
	readonly resolveSession: (
		request: Request,
	) => Promise<ComposerEdgeSession | null> | ComposerEdgeSession | null;
	readonly checkRateLimit: (
		request: Request,
		session: ComposerEdgeSession,
	) => Promise<ComposerRateLimitDecision> | ComposerRateLimitDecision;
	readonly upstream: ComposerProxyUpstream;
}

const DEFAULT_SERVICE_BINDING_COMPOSE_URL = 'https://composer-proxy.internal/compose';

function jsonEdgeError(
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

function readNormalizedUpstreamError(raw: unknown): {
	readonly code: string;
	readonly message: string;
} {
	const fallbackCode = 'upstream-compose-error';
	const fallbackMessage = 'Composer upstream request failed.';
	if (typeof raw !== 'object' || raw === null) {
		return { code: fallbackCode, message: fallbackMessage };
	}
	const rawError = 'error' in raw ? raw.error : undefined;
	const rawMessage = 'message' in raw ? raw.message : undefined;
	if (typeof rawError === 'string' && rawError.trim().length > 0) {
		return {
			code: rawError.trim(),
			message:
				typeof rawMessage === 'string' && rawMessage.trim().length > 0
					? rawMessage.trim()
					: fallbackMessage,
		};
	}
	if (typeof rawError === 'object' && rawError !== null) {
		const nestedCode = 'code' in rawError ? rawError.code : undefined;
		const nestedMessage = 'message' in rawError ? rawError.message : undefined;
		return {
			code:
				typeof nestedCode === 'string' && nestedCode.trim().length > 0
					? nestedCode.trim()
					: fallbackCode,
			message:
				typeof nestedMessage === 'string' && nestedMessage.trim().length > 0
					? nestedMessage.trim()
					: fallbackMessage,
		};
	}
	return { code: fallbackCode, message: fallbackMessage };
}

function buildSanitizedOutboundRequest(
	targetUrl: string,
	serializedBody: string,
	signal: AbortSignal,
): Request {
	const outboundHeaders = new Headers();
	outboundHeaders.set('content-type', 'application/json');
	outboundHeaders.set('accept', 'application/x-ndjson');

	return new Request(targetUrl, {
		method: 'POST',
		headers: outboundHeaders,
		body: serializedBody,
		redirect: 'manual',
		signal,
	});
}

/**
 * Same-origin `POST /api/ui/compose` edge forwarder shared by Cloudflare (Service Binding)
 * and Node hosts (R10 / M10):
 * 1. Authenticates session (`401` with 0 upstream calls if signed out).
 * 2. Requires `Content-Type: application/json` (`415` before consuming rate-limit quota).
 * 3. Enforces rate limit (`429` + `Retry-After` with 0 upstream calls if limited).
 * 4. Strictly validates request JSON via `ComposerTaskRequestSchema` (`400` with 0 upstream calls).
 * 5. Builds a fresh outbound `Request` carrying ONLY `Content-Type: application/json`,
 *    `Accept: application/x-ndjson`, and the serialized validated JSON body — ZERO `Cookie`,
 *    ZERO `Authorization`, and ZERO forwarded inbound client headers.
 * 6. Clamps unexpected upstream statuses (including `3xx` redirects) to flat `502` and
 *    streams `2xx` `application/x-ndjson` responses back with `Cache-Control: no-store`.
 */
export async function forwardComposeRequest(
	options: ForwardComposeRequestOptions,
): Promise<Response> {
	if (options.request.method !== 'POST') {
		return jsonEdgeError(405, 'method-not-allowed', 'Use POST /api/ui/compose.', {
			allow: 'POST',
		});
	}

	const session = await options.resolveSession(options.request);
	if (session === null) {
		return jsonEdgeError(401, 'unauthenticated', 'Sign in before using the Request Bar composer.');
	}

	const contentType =
		options.request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
	if (contentType !== 'application/json') {
		return jsonEdgeError(
			415,
			'unsupported-media-type',
			'Composer requests must use Content-Type: application/json.',
		);
	}

	const rateLimit = await options.checkRateLimit(options.request, session);
	if (!rateLimit.allowed) {
		const retryAfter = Math.max(1, Math.ceil(rateLimit.retryAfterSeconds));
		return jsonEdgeError(429, 'rate-limited', 'Too many composer requests. Try again shortly.', {
			'retry-after': String(retryAfter),
		});
	}

	let rawBody: unknown;
	try {
		rawBody = await options.request.json();
	} catch {
		return jsonEdgeError(400, 'invalid-json', 'Composer request body must be valid JSON.');
	}

	const parsed = ComposerTaskRequestSchema.safeParse(rawBody);
	if (!parsed.success) {
		return jsonEdgeError(
			400,
			'invalid-request',
			'Send a task request with location and task. ' +
				parsed.error.issues
					.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
					.join('; '),
		);
	}

	const serializedValidatedBody = JSON.stringify(parsed.data);
	const targetUrl =
		options.upstream.kind === 'service-binding'
			? (options.upstream.composeUrl ?? DEFAULT_SERVICE_BINDING_COMPOSE_URL)
			: options.upstream.upstreamUrl;

	const outboundRequest = buildSanitizedOutboundRequest(
		targetUrl,
		serializedValidatedBody,
		options.request.signal,
	);

	let upstreamResponse: Response;
	try {
		upstreamResponse =
			options.upstream.kind === 'service-binding'
				? await options.upstream.service.fetch(outboundRequest)
				: await options.upstream.fetchImpl(outboundRequest);
	} catch (error) {
		return jsonEdgeError(
			502,
			'upstream-unavailable',
			error instanceof Error ? error.message : 'Composer proxy upstream is unavailable.',
		);
	}

	if (upstreamResponse.status < 200 || upstreamResponse.status >= 300) {
		if (upstreamResponse.status < 400) {
			await upstreamResponse.body?.cancel().catch((): undefined => undefined);
			return jsonEdgeError(
				502,
				'upstream-http-error',
				`Composer upstream returned unexpected HTTP ${String(upstreamResponse.status)}.`,
			);
		}
		const rawUpstreamError: unknown = await upstreamResponse.json().catch((): null => null);
		const normalized = readNormalizedUpstreamError(rawUpstreamError);
		const retryAfter =
			upstreamResponse.status === 429 || upstreamResponse.status === 503
				? upstreamResponse.headers.get('retry-after')
				: null;
		return jsonEdgeError(
			upstreamResponse.status,
			normalized.code,
			normalized.message,
			retryAfter === null ? undefined : { 'retry-after': retryAfter },
		);
	}

	const responseHeaders = new Headers();
	const upstreamContentType = upstreamResponse.headers.get('content-type');
	responseHeaders.set('content-type', upstreamContentType ?? 'application/x-ndjson; charset=utf-8');
	responseHeaders.set('cache-control', 'no-store');

	return new Response(upstreamResponse.body, {
		status: upstreamResponse.status,
		headers: responseHeaders,
	});
}
