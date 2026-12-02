import { describe, expect, it, vi } from 'vitest';

import {
	createPerUserComposeRateLimiter,
	DEFAULT_COMPOSE_RATE_LIMIT,
	respondToUiComposeRequest,
} from './sign-in-compose-route';

const VALID_BODY = {
	submissionId: '11111111-1111-4111-8111-111111111111',
	prompt: 'Show pending approvals',
	destination: 'approvals',
	organizationName: 'Sunstack',
	viewerRole: 'owner',
	activeProposalKind: null,
	knownWorkspaces: [],
	knownPasskeys: [],
	pendingApprovalCount: 0,
};

describe('respondToUiComposeRequest (POST /api/ui/compose)', () => {
	it('returns 405 on non-POST and 401 when signed out with 0 upstream calls', async () => {
		const upstreamFetch = vi.fn();
		const checkRateLimit = createPerUserComposeRateLimiter({ clock: { now: () => 1_000_000 } });
		const methodResponse = await respondToUiComposeRequest({
			request: new Request('https://auth.example.invalid/api/ui/compose', { method: 'GET' }),
			readAccount: async () => ({
				userId: 'person-1',
				activeOrganization: { organizationId: 'org-1' },
			}),
			checkRateLimit,
			composerProxy: { kind: 'service-binding', service: { fetch: upstreamFetch } },
		});
		expect(methodResponse.status).toBe(405);
		expect(methodResponse.headers.get('allow')).toBe('POST');
		expect(upstreamFetch).not.toHaveBeenCalled();

		const signedOutResponse = await respondToUiComposeRequest({
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(VALID_BODY),
			}),
			readAccount: async () => null,
			checkRateLimit,
			composerProxy: { kind: 'service-binding', service: { fetch: upstreamFetch } },
		});
		expect(signedOutResponse.status).toBe(401);
		expect(upstreamFetch).not.toHaveBeenCalled();
	});

	it('returns 503 after auth check when composerProxy is not configured', async () => {
		const checkRateLimit = createPerUserComposeRateLimiter({ clock: { now: () => 1_000_000 } });
		const response = await respondToUiComposeRequest({
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(VALID_BODY),
			}),
			readAccount: async () => ({
				userId: 'person-1',
				activeOrganization: { organizationId: 'org-1' },
			}),
			checkRateLimit,
		});
		expect(response.status).toBe(503);
		const payload: unknown = await response.json();
		expect(payload).toMatchObject({ error: { code: 'composer-proxy-unavailable' } });
	});

	it('strips Cookie and Authorization headers and streams NDJSON when authenticated', async () => {
		const captured: Request[] = [];
		const ndjson = '{"op":"add","path":"/root","value":"stack"}\n';
		const checkRateLimit = createPerUserComposeRateLimiter({ clock: { now: () => 1_000_000 } });
		const response = await respondToUiComposeRequest({
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					cookie: 'better-auth.session_token=top-secret',
					authorization: 'Bearer secret-token',
				},
				body: JSON.stringify(VALID_BODY),
			}),
			readAccount: async () => ({
				userId: 'person-1',
				activeOrganization: { organizationId: 'org-1' },
			}),
			checkRateLimit,
			composerProxy: {
				kind: 'service-binding',
				service: {
					fetch: async (outbound) => {
						captured.push(outbound);
						return new Response(ndjson, {
							status: 200,
							headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
						});
					},
				},
			},
		});

		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(captured).toHaveLength(1);
		expect(captured[0]?.headers.get('cookie')).toBeNull();
		expect(captured[0]?.headers.get('authorization')).toBeNull();
		expect(await response.text()).toBe(ndjson);
	});

	it('enforces per-user sliding-window rate limit (429 + Retry-After + 0 proxy calls), isolates users, and resets after windowMs', async () => {
		expect(DEFAULT_COMPOSE_RATE_LIMIT).toEqual({ limit: 20, windowMs: 60_000 });
		let clockMs = 1_000_000;
		const checkRateLimit = createPerUserComposeRateLimiter({
			clock: { now: () => clockMs },
			limit: 2,
			windowMs: 60_000,
		});
		const upstreamFetch = vi.fn(
			async () =>
				new Response('{"op":"add","path":"/root","value":"stack"}\n', {
					status: 200,
					headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
				}),
		);
		const sendForUser = async (userId: string): Promise<Response> =>
			await respondToUiComposeRequest({
				request: new Request('https://auth.example.invalid/api/ui/compose', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(VALID_BODY),
				}),
				readAccount: async () => ({
					userId,
					activeOrganization: { organizationId: 'org-1' },
				}),
				checkRateLimit,
				composerProxy: { kind: 'service-binding', service: { fetch: upstreamFetch } },
			});

		expect((await sendForUser('person-a')).status).toBe(200);
		clockMs += 10_000;
		expect((await sendForUser('person-a')).status).toBe(200);
		expect(upstreamFetch).toHaveBeenCalledTimes(2);

		// 3rd request within window is rejected with 429 + Retry-After and 0 upstream calls.
		clockMs += 5_000;
		const limited = await sendForUser('person-a');
		expect(limited.status).toBe(429);
		expect(limited.headers.get('retry-after')).toBe('45');
		expect(upstreamFetch).toHaveBeenCalledTimes(2);

		// A different authenticated user is isolated and passes cleanly.
		expect((await sendForUser('person-b')).status).toBe(200);
		expect(upstreamFetch).toHaveBeenCalledTimes(3);

		// Once 60_000ms elapses from person-a's first call, the sliding window admits again.
		clockMs = 1_060_000;
		expect((await sendForUser('person-a')).status).toBe(200);
		expect(upstreamFetch).toHaveBeenCalledTimes(4);
	});
});
