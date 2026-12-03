import { createPerUserComposeRateLimiter } from '@agent-collaboration/sign-in-core/better-auth';
import { describe, expect, it, vi } from 'vitest';

import { resolveWorkerComposeRateLimit } from '#sign-in-host-cloudflare/worker-compose-rate-limit';

describe('resolveWorkerComposeRateLimit (Cloudflare Worker per-request compose quota)', () => {
	it('persists per-user compose quota across separate per-request handler resolutions when COMPOSER_REQUESTS is absent', async () => {
		let clockMs = 1_000_000;
		const sharedLimiter = createPerUserComposeRateLimiter({
			clock: { now: () => clockMs },
			limit: 2,
			windowMs: 60_000,
		});
		const bindings = {};

		// Simulate 3 separate Cloudflare fetch() invocations creating a fresh handler each time.
		const first = await resolveWorkerComposeRateLimit(
			bindings,
			sharedLimiter,
		)({
			userId: 'user-a',
		});
		clockMs += 5_000;
		const second = await resolveWorkerComposeRateLimit(
			bindings,
			sharedLimiter,
		)({
			userId: 'user-a',
		});
		clockMs += 5_000;
		const third = await resolveWorkerComposeRateLimit(
			bindings,
			sharedLimiter,
		)({
			userId: 'user-a',
		});

		expect(first).toEqual({ allowed: true });
		expect(second).toEqual({ allowed: true });
		expect(third).toEqual({ allowed: false, retryAfterSeconds: 50 });

		// Separate user remains isolated.
		const otherUser = await resolveWorkerComposeRateLimit(
			bindings,
			sharedLimiter,
		)({
			userId: 'user-b',
		});
		expect(otherUser).toEqual({ allowed: true });
	});

	it('uses optional COMPOSER_REQUESTS RateLimit binding with key ui-compose:<userId> and fails closed on denial or thrown error', async () => {
		const limitMock = vi
			.fn<(input: { readonly key: string }) => Promise<unknown>>()
			.mockResolvedValueOnce({ success: true })
			.mockResolvedValueOnce({ success: false })
			.mockRejectedValueOnce(new Error('Rate limiter unavailable'))
			.mockResolvedValueOnce({ unexpected: 'shape' });

		const bindings = {
			COMPOSER_REQUESTS: {
				limit: limitMock,
			},
		};
		const checker = resolveWorkerComposeRateLimit(bindings);

		expect(await checker({ userId: 'person-42' })).toEqual({ allowed: true });
		expect(await checker({ userId: 'person-42' })).toEqual({
			allowed: false,
			retryAfterSeconds: 60,
		});
		expect(await checker({ userId: 'person-42' })).toEqual({
			allowed: false,
			retryAfterSeconds: 60,
		});
		expect(await checker({ userId: 'person-42' })).toEqual({
			allowed: false,
			retryAfterSeconds: 60,
		});

		expect(limitMock).toHaveBeenCalledTimes(4);
		expect(limitMock).toHaveBeenNthCalledWith(1, { key: 'ui-compose:person-42' });
	});
});
