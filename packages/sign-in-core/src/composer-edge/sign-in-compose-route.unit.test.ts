import { describe, expect, it, vi } from 'vitest';

import {
	createPerUserComposeRateLimiter,
	DEFAULT_COMPOSE_RATE_LIMIT,
	respondToUiComposeRequest,
} from './sign-in-compose-route';

const VALID_BODY = {
	submissionId: '11111111-1111-7111-8111-111111111111',
	prompt: 'Show pending approvals',
	organizationName: 'Sunstack',
	viewerRole: 'owner',
	location: {
		page: 'approvals',
		selection: null,
		listFilter: null,
		visibleItems: [
			{ itemKind: 'workspace', itemId: 'ws-staging', title: 'staging' },
			{ itemKind: 'passkey', itemId: 'pk-1', title: 'YubiKey 5C' },
		],
		knownThreads: [],
		knownLiveAgents: [],
		availableCardKinds: ['createWorkspace'],
	},
	task: {
		turns: [{ ask: 'Create a workspace', replyText: 'Which name?' }],
		draft: { cardKind: 'createWorkspace', fields: [{ fieldId: 'name', value: 'staging' }] },
	},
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
		expect(await methodResponse.json()).toEqual({
			error: 'method-not-allowed',
			message: 'Use POST /api/ui/compose.',
		});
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
		expect(await signedOutResponse.json()).toEqual({
			error: 'unauthenticated',
			message: 'Sign in to ask Switchboard.',
		});
		expect(upstreamFetch).not.toHaveBeenCalled();

		const wrongContentType = await respondToUiComposeRequest({
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { 'content-type': 'text/plain' },
				body: JSON.stringify(VALID_BODY),
			}),
			readAccount: async () => ({
				userId: 'person-1',
				activeOrganization: { organizationId: 'org-1' },
			}),
			checkRateLimit,
			composerProxy: { kind: 'service-binding', service: { fetch: upstreamFetch } },
		});
		expect(wrongContentType.status).toBe(415);
		expect(await wrongContentType.json()).toEqual({
			error: 'unsupported-media-type',
			message: 'Composer requests must use Content-Type: application/json.',
		});
		expect(upstreamFetch).not.toHaveBeenCalled();
	});

	it.each([
		{
			destination: 'approvals',
			activeProposalKind: null,
			knownWorkspaces: [],
			knownPasskeys: [],
			pendingApprovalCount: 0,
			prompt: VALID_BODY.prompt,
			submissionId: VALID_BODY.submissionId,
			organizationName: VALID_BODY.organizationName,
			viewerRole: 'owner',
		},
		{ ...VALID_BODY, location: { ...VALID_BODY.location, unpublished: 'hidden' } },
		{
			...VALID_BODY,
			task: {
				...VALID_BODY.task,
				turns: Array.from({ length: 20 }, () => VALID_BODY.task.turns[0]),
			},
		},
		{
			...VALID_BODY,
			task: {
				...VALID_BODY.task,
				draft: {
					cardKind: 'createWorkspace',
					fields: [{ fieldId: 'undeclared', value: 'private' }],
				},
			},
		},
	])('refuses old or out-of-contract requests before forwarding %#', async (body) => {
		const upstreamFetch = vi.fn();
		const response = await respondToUiComposeRequest({
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
			}),
			readAccount: async () => ({
				userId: 'person',
				activeOrganization: { organizationId: 'org' },
			}),
			checkRateLimit: () => ({ allowed: true }),
			composerProxy: { kind: 'service-binding', service: { fetch: upstreamFetch } },
		});
		expect(response.status).toBe(400);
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
		expect(payload).toEqual({
			error: 'composer-proxy-unavailable',
			message: 'Composer proxy is not configured on this host.',
		});
	});

	it('strips Cookie and Authorization headers and streams NDJSON when authenticated', async () => {
		const captured: Request[] = [];
		const ndjson = '{"type":"root","mode":"show","drawerSize":null}\n{"type":"done"}\n';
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
		expect(captured[0]?.redirect).toBe('manual');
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
				new Response('{"type":"root","mode":"show","drawerSize":null}\n{"type":"done"}\n', {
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

	it('normalizes non-2xx upstream composer responses (nested JSON, flat JSON, or plain text) into flat { error, message }', async () => {
		const upstreamCases: readonly {
			readonly status: number;
			readonly body: string;
			readonly headers?: Record<string, string>;
			readonly expectedError: string;
			readonly expectedMessage: string;
			readonly expectedRetryAfter: string | null;
		}[] = [
			{
				status: 503,
				body: JSON.stringify({
					error: { code: 'upstream-not-configured', message: 'Missing API key.' },
				}),
				headers: { 'content-type': 'application/json', 'retry-after': '15' },
				expectedError: 'upstream-not-configured',
				expectedMessage: 'Missing API key.',
				expectedRetryAfter: '15',
			},
			{
				status: 502,
				body: JSON.stringify({
					error: 'upstream-invalid-output',
					message: 'Upstream model emitted invalid stream.',
				}),
				headers: { 'content-type': 'application/json' },
				expectedError: 'upstream-invalid-output',
				expectedMessage: 'Upstream model emitted invalid stream.',
				expectedRetryAfter: null,
			},
			{
				status: 502,
				body: '<html>502 Bad Gateway</html>',
				headers: { 'content-type': 'text/html' },
				expectedError: 'upstream-compose-error',
				expectedMessage: 'Composer upstream request failed.',
				expectedRetryAfter: null,
			},
		];

		for (const testCase of upstreamCases) {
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
				checkRateLimit: () => ({ allowed: true }),
				composerProxy: {
					kind: 'service-binding',
					service: {
						fetch: async () =>
							new Response(testCase.body, {
								status: testCase.status,
								headers: testCase.headers,
							}),
					},
				},
			});

			expect(response.status).toBe(testCase.status);
			expect(response.headers.get('content-type')).toContain('application/json');
			expect(response.headers.get('cache-control')).toBe('no-store');
			expect(response.headers.get('retry-after')).toBe(testCase.expectedRetryAfter);
			const parsed: unknown = await response.json();
			expect(parsed).toEqual({
				error: testCase.expectedError,
				message: testCase.expectedMessage,
			});
			expect(
				typeof parsed === 'object' && parsed !== null ? Object.keys(parsed).sort() : [],
			).toEqual(['error', 'message']);
		}
	});

	it('rejects repeated non-JSON 415 calls without consuming the authenticated user rate-limit quota', async () => {
		const checkRateLimit = createPerUserComposeRateLimiter({
			clock: { now: () => 1_000_000 },
			limit: 2,
			windowMs: 60_000,
		});
		const upstreamFetch = vi.fn(
			async () =>
				new Response('{"type":"root","mode":"show","drawerSize":null}\n{"type":"done"}\n', {
					status: 200,
					headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
				}),
		);
		const readAccount = async (): Promise<{
			readonly userId: string;
			readonly activeOrganization: { readonly organizationId: string };
		}> => ({
			userId: 'person-415',
			activeOrganization: { organizationId: 'org-1' },
		});

		for (let attempt = 0; attempt < 5; attempt += 1) {
			const rejected = await respondToUiComposeRequest({
				request: new Request('https://auth.example.invalid/api/ui/compose', {
					method: 'POST',
					headers: { 'content-type': 'text/plain' },
					body: JSON.stringify(VALID_BODY),
				}),
				readAccount,
				checkRateLimit,
				composerProxy: { kind: 'service-binding', service: { fetch: upstreamFetch } },
			});
			expect(rejected.status).toBe(415);
			expect(await rejected.json()).toEqual({
				error: 'unsupported-media-type',
				message: 'Composer requests must use Content-Type: application/json.',
			});
		}
		expect(upstreamFetch).not.toHaveBeenCalled();

		// Full quota (2 calls) remains available for valid JSON requests.
		for (let attempt = 0; attempt < 2; attempt += 1) {
			const ok = await respondToUiComposeRequest({
				request: new Request('https://auth.example.invalid/api/ui/compose', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(VALID_BODY),
				}),
				readAccount,
				checkRateLimit,
				composerProxy: { kind: 'service-binding', service: { fetch: upstreamFetch } },
			});
			expect(ok.status).toBe(200);
		}
		expect(upstreamFetch).toHaveBeenCalledTimes(2);

		const third = await respondToUiComposeRequest({
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(VALID_BODY),
			}),
			readAccount,
			checkRateLimit,
			composerProxy: { kind: 'service-binding', service: { fetch: upstreamFetch } },
		});
		expect(third.status).toBe(429);
		expect(upstreamFetch).toHaveBeenCalledTimes(2);
	});

	it('clamps upstream 3xx redirects from COMPOSER_PROXY to flat 502 upstream-http-error without leaking Location or Retry-After', async () => {
		const captured: Request[] = [];
		let bodyCancelled = false;
		const redirectBody = new ReadableStream<Uint8Array>({
			cancel(): void {
				bodyCancelled = true;
			},
		});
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
			checkRateLimit: () => ({ allowed: true }),
			composerProxy: {
				kind: 'service-binding',
				service: {
					fetch: async (outbound) => {
						captured.push(outbound);
						return new Response(redirectBody, {
							status: 302,
							headers: {
								location: 'https://redirect.example.invalid/secret',
								'retry-after': '12',
							},
						});
					},
				},
			},
		});

		expect(captured).toHaveLength(1);
		expect(captured[0]?.redirect).toBe('manual');
		expect(bodyCancelled).toBe(true);
		expect(response.status).toBe(502);
		expect(response.headers.get('location')).toBeNull();
		expect(response.headers.get('retry-after')).toBeNull();
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('content-type')).toContain('application/json');
		const parsed: unknown = await response.json();
		expect(parsed).toEqual({
			error: 'upstream-http-error',
			message: 'Composer upstream returned unexpected HTTP 302.',
		});
		expect(typeof parsed === 'object' && parsed !== null ? Object.keys(parsed).sort() : []).toEqual(
			['error', 'message'],
		);
	});
});
