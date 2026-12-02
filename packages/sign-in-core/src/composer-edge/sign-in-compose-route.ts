import {
	forwardComposeRequest,
	type ComposerEdgeSession,
	type ComposerProxyUpstream,
	type ComposerRateLimitDecision,
} from '#sign-in-core/composer-edge/composer-proxy-forwarder';

export const uiComposePath = '/api/ui/compose';

export type ComposerProxyTarget = ComposerProxyUpstream;

export interface ComposeRateLimitPolicy {
	readonly limit: number;
	readonly windowMs: number;
}

export const DEFAULT_COMPOSE_RATE_LIMIT: ComposeRateLimitPolicy = {
	limit: 20,
	windowMs: 60_000,
};

export type ComposeRateLimitChecker = (
	session: ComposerEdgeSession,
) => ComposerRateLimitDecision | Promise<ComposerRateLimitDecision>;

/**
 * Per-user sliding-window rate limiter keyed by authenticated `userId` using an injected clock.
 * Fails closed with HTTP `429` + `Retry-After` before forwarding to the composer proxy.
 */
export function createPerUserComposeRateLimiter(options: {
	readonly clock: { readonly now: () => number };
	readonly limit?: number;
	readonly windowMs?: number;
}): ComposeRateLimitChecker {
	const limit = Math.max(1, Math.floor(options.limit ?? DEFAULT_COMPOSE_RATE_LIMIT.limit));
	const windowMs = Math.max(1, Math.floor(options.windowMs ?? DEFAULT_COMPOSE_RATE_LIMIT.windowMs));
	const timestampsByUser = new Map<string, number[]>();

	return (session: ComposerEdgeSession): ComposerRateLimitDecision => {
		const now = options.clock.now();
		const cutoff = now - windowMs;
		const existing = timestampsByUser.get(session.userId);
		const recent = existing === undefined ? [] : existing.filter((ts) => ts > cutoff);

		if (recent.length >= limit) {
			const oldest = recent[0] ?? now;
			const retryAfterMs = Math.max(1, oldest + windowMs - now);
			timestampsByUser.set(session.userId, recent);
			return {
				allowed: false,
				retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
			};
		}

		recent.push(now);
		timestampsByUser.set(session.userId, recent);
		return { allowed: true };
	};
}

export interface ComposeAccountSummary {
	readonly userId: string;
	readonly activeOrganization: { readonly organizationId: string } | null;
}

export interface RespondToUiComposeProps {
	readonly request: Request;
	readonly readAccount: () => Promise<ComposeAccountSummary | null>;
	readonly checkRateLimit: ComposeRateLimitChecker;
	readonly composerProxy?: ComposerProxyTarget;
}

function jsonComposeError(
	status: number,
	code: string,
	message: string,
	extraHeaders?: Readonly<Record<string, string>>,
): Response {
	const headers = new Headers(extraHeaders);
	headers.set('content-type', 'application/json; charset=utf-8');
	headers.set('cache-control', 'no-store');
	return new Response(JSON.stringify({ error: { code, message } }), {
		status,
		headers,
	});
}

/**
 * Same-origin `POST /api/ui/compose` route adapter for `createSignInHttpHandler`.
 * Runs after `admitSignInRequest` (`AUTH_REQUESTS` rate limit):
 * 1. Rejects non-POST with `405` (`Allow: POST`), 0 upstream calls.
 * 2. Resolves authenticated session read-only (`401` if signed out, 0 upstream calls).
 * 3. Returns `503` cleanly if `composerProxy` is not configured on this host.
 * 4. Enforces per-user sliding-window rate limiting (`429` + `Retry-After`, 0 upstream calls).
 * 5. Delegates to `forwardComposeRequest` to strictly validate JSON and strip all
 *    `Cookie`, `Authorization`, and client headers before forwarding.
 */
export async function respondToUiComposeRequest(props: RespondToUiComposeProps): Promise<Response> {
	if (props.request.method !== 'POST') {
		return jsonComposeError(405, 'method-not-allowed', 'Use POST /api/ui/compose.', {
			allow: 'POST',
		});
	}

	const account = await props.readAccount();
	if (account === null) {
		return jsonComposeError(
			401,
			'unauthenticated',
			'Sign in before using the Request Bar composer.',
		);
	}

	if (props.composerProxy === undefined) {
		return jsonComposeError(
			503,
			'composer-proxy-unavailable',
			'Composer proxy is not configured on this host.',
		);
	}

	return await forwardComposeRequest({
		request: props.request,
		resolveSession: () => ({
			userId: account.userId,
			...(account.activeOrganization === null
				? {}
				: { organizationId: account.activeOrganization.organizationId }),
		}),
		checkRateLimit: (_request, session) => props.checkRateLimit(session),
		upstream: props.composerProxy,
	});
}
