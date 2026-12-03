import {
	createPerUserComposeRateLimiter,
	type ComposeRateLimitChecker,
} from '@agent-collaboration/sign-in-core/better-auth';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { z } from 'zod';

z.config({ jitless: true });

const rateLimitOutcomeSchema = z.object({
	success: z.boolean(),
});

interface WorkerRateLimitBinding {
	readonly limit: (input: { readonly key: string }) => Promise<unknown>;
}

function isWorkerRateLimitBinding(value: unknown): value is WorkerRateLimitBinding {
	return (
		typeof value === 'object' &&
		value !== null &&
		'limit' in value &&
		typeof value.limit === 'function'
	);
}

const defaultWorkerComposeRateLimiter: ComposeRateLimitChecker = createPerUserComposeRateLimiter({
	clock: createWebSignInCapabilities().clock,
});

/**
 * Resolves the per-user compose rate limiter for a Cloudflare Worker request:
 * 1. If the optional `COMPOSER_REQUESTS` RateLimit binding is present, checks
 *    `binding.limit({ key: "ui-compose:<userId>" })` and fails closed on denial or error.
 * 2. Otherwise returns the isolate-scoped fallback sliding-window limiter so quota persists
 *    across per-request `createSignInHttpHandler` invocations.
 */
export function resolveWorkerComposeRateLimit(
	bindings: object,
	fallbackLimiter?: ComposeRateLimitChecker,
): ComposeRateLimitChecker {
	const candidate: unknown = Reflect.get(bindings, 'COMPOSER_REQUESTS');
	if (!isWorkerRateLimitBinding(candidate)) {
		return fallbackLimiter ?? defaultWorkerComposeRateLimiter;
	}
	return async (session) => {
		try {
			const rawOutcome = await candidate.limit({ key: `ui-compose:${session.userId}` });
			const parsed = rateLimitOutcomeSchema.safeParse(rawOutcome);
			if (parsed.success && parsed.data.success) {
				return { allowed: true };
			}
			return { allowed: false, retryAfterSeconds: 60 };
		} catch {
			return { allowed: false, retryAfterSeconds: 60 };
		}
	};
}
