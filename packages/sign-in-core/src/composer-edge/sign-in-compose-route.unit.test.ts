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

const expectedOrigin = 'https://auth.example.invalid';
const enrolledAccount = {
	userId: 'person-1',
	activeOrganization: { organizationId: 'org-1' },
	factorPage: 'confirmed',
} as const;
const composeUrl = expectedOrigin + '/api/ui/compose';

describe('compose request admission', () => {
	it.each([
		{},
		{ origin: 'https://other.invalid' },
		{ origin: expectedOrigin, 'sec-fetch-site': 'cross-site' },
		{ origin: expectedOrigin, 'sec-fetch-site': 'same-site' },
		{ origin: expectedOrigin, authorization: 'Bearer synthetic' },
		{ origin: expectedOrigin, dpop: 'synthetic' },
	])('rejects ambiguous or non-origin requests before reading accounts %#', async (headers) => {
		const readAccount = vi.fn(async () => enrolledAccount);
		const fetchImpl = vi.fn();
		const response = await respondToUiComposeRequest({
			request: new Request(composeUrl, {
				method: 'POST',
				headers,
				body: JSON.stringify(VALID_BODY),
			}),
			expectedOrigin,
			readAccount,
			checkRateLimit: () => ({ allowed: true }),
			composerProxy: { kind: 'service-binding', service: { fetch: fetchImpl } },
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			error: 'origin-refused',
			message: 'Same-origin browser session required for /api/ui/compose.',
		});
		expect(readAccount).not.toHaveBeenCalled();
		expect(fetchImpl).not.toHaveBeenCalled();
	});
	it.each([
		{ activeOrganization: null },
		{ factorPage: 'enroll-app' },
		{ factorPage: 'hidden' },
	] as const)('requires enrolled membership before proxy availability %#', async (override) => {
		const checkRateLimit = vi.fn();
		const response = await respondToUiComposeRequest({
			request: new Request(composeUrl, { method: 'POST', headers: { origin: expectedOrigin } }),
			expectedOrigin,
			readAccount: async () => ({ ...enrolledAccount, ...override }),
			checkRateLimit,
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			error: 'organization-access-required',
			message: 'Complete sign-in setup and select an active organization to ask Switchboard.',
		});
		expect(checkRateLimit).not.toHaveBeenCalled();
	});
	it('keeps gateway details out of proxy failures', async () => {
		const response = await respondToUiComposeRequest({
			request: new Request(composeUrl, {
				method: 'POST',
				headers: { origin: expectedOrigin, 'content-type': 'application/json' },
				body: JSON.stringify(VALID_BODY),
			}),
			expectedOrigin,
			readAccount: async () => enrolledAccount,
			checkRateLimit: () => ({ allowed: true }),
			composerProxy: {
				kind: 'service-binding',
				service: {
					fetch: async () => {
						throw new Error(
							'fetch failed for https://gateway.ai.cloudflare.com/v1/11112222333344445555666677778888/gw/openrouter/v1/chat/completions',
						);
					},
				},
			},
		});
		expect(response.status).toBe(502);
		const text = await response.text();
		expect(text).not.toContain('gateway.ai.cloudflare.com');
		expect(text).not.toContain('11112222333344445555666677778888');
		expect(JSON.parse(text)).toEqual({
			error: 'upstream-unavailable',
			message: 'Composer proxy upstream is unavailable.',
		});
	});

	it.each([
		['declared overflow', '70000', '{}', 413, 'Request body exceeds the 64 KiB limit.'],
		[
			'chunked overflow',
			null,
			new ReadableStream<Uint8Array>({
				start(controller): void {
					controller.enqueue(new Uint8Array(65_536));
					controller.enqueue(new Uint8Array(1));
					controller.close();
				},
			}),
			413,
			'Request body exceeds the 64 KiB limit.',
		],
		[
			'depth 33',
			null,
			'{"a":'.repeat(33) + '1' + '}'.repeat(33),
			400,
			'Request JSON nesting limit exceeded.',
		],
		['duplicate keys', null, '{"a":1,"a":2}', 400, 'Request JSON must not contain duplicate keys.'],
		['invalid UTF-8', null, new Uint8Array([34, 255, 34]), 400, 'Request body must be valid JSON.'],
	] as const)('rejects %s before forwarding', async (_, length, body, status, message) => {
		const headers = new Headers({
			'content-type': 'application/json',
			origin: 'https://auth.example.invalid',
		});
		if (length !== null) headers.set('content-length', length);
		const init = { method: 'POST', headers, body, duplex: 'half' } as const;
		const request = new Request('https://auth.example.invalid/api/ui/compose', init);
		const fetchImpl = vi.fn();
		const response = await respondToUiComposeRequest({
			request,
			expectedOrigin,
			readAccount: async () => enrolledAccount,
			checkRateLimit: () => ({ allowed: true }),
			composerProxy: { kind: 'service-binding', service: { fetch: fetchImpl } },
		});
		expect(response.status).toBe(status);
		expect(await response.json()).toEqual({
			error: status === 413 ? 'payload-too-large' : 'invalid-json',
			message,
		});
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});

describe('respondToUiComposeRequest (POST /api/ui/compose)', () => {
	it('returns 405 on non-POST and 401 when signed out with 0 upstream calls', async () => {
		const upstreamFetch = vi.fn();
		const checkRateLimit = createPerUserComposeRateLimiter({ clock: { now: () => 1_000_000 } });
		const methodResponse = await respondToUiComposeRequest({
			expectedOrigin,
			request: new Request('https://auth.example.invalid/api/ui/compose', { method: 'GET' }),
			readAccount: async () => ({
				userId: 'person-1',
				factorPage: 'confirmed',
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
			expectedOrigin,
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { origin: expectedOrigin, 'content-type': 'application/json' },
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
			expectedOrigin,
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { origin: expectedOrigin, 'content-type': 'text/plain' },
				body: JSON.stringify(VALID_BODY),
			}),
			readAccount: async () => ({
				userId: 'person-1',
				factorPage: 'confirmed',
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
			expectedOrigin,
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { origin: expectedOrigin, 'content-type': 'application/json' },
				body: JSON.stringify(body),
			}),
			readAccount: async () => ({
				userId: 'person',
				factorPage: 'confirmed',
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
			expectedOrigin,
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { origin: expectedOrigin, 'content-type': 'application/json' },
				body: JSON.stringify(VALID_BODY),
			}),
			readAccount: async () => ({
				userId: 'person-1',
				factorPage: 'confirmed',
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

	it.each(['confirmed', 'confirm'] as const)(
		'strips browser headers and streams NDJSON for %s',
		async (factorPage) => {
			const captured: Request[] = [];
			const ndjson = '{"type":"root","mode":"show","drawerSize":null}\n{"type":"done"}\n';
			const checkRateLimit = createPerUserComposeRateLimiter({ clock: { now: () => 1_000_000 } });
			const response = await respondToUiComposeRequest({
				expectedOrigin,
				request: new Request('https://auth.example.invalid/api/ui/compose', {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						cookie: 'better-auth.session_token=top-secret',
						origin: expectedOrigin,
						'x-custom-secret': 'drop',
						'sec-fetch-site': 'same-origin',
					},
					body: JSON.stringify(VALID_BODY),
				}),
				readAccount: async () => ({
					userId: 'person-1',
					factorPage,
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
								headers: {
									origin: expectedOrigin,
									'content-type': 'application/x-ndjson; charset=utf-8',
								},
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
			expect(captured[0]?.headers.get('x-custom-secret')).toBeNull();
			expect(await response.text()).toBe(ndjson);
		},
	);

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
					headers: {
						origin: expectedOrigin,
						'content-type': 'application/x-ndjson; charset=utf-8',
					},
				}),
		);
		const sendForUser = async (userId: string): Promise<Response> =>
			await respondToUiComposeRequest({
				expectedOrigin,
				request: new Request('https://auth.example.invalid/api/ui/compose', {
					method: 'POST',
					headers: { origin: expectedOrigin, 'content-type': 'application/json' },
					body: JSON.stringify(VALID_BODY),
				}),
				readAccount: async () => ({
					userId,
					factorPage: 'confirmed',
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
				headers: {
					origin: expectedOrigin,
					'content-type': 'application/json',
					'retry-after': '15',
				},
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
				headers: { origin: expectedOrigin, 'content-type': 'application/json' },
				expectedError: 'upstream-invalid-output',
				expectedMessage: 'Upstream model emitted invalid stream.',
				expectedRetryAfter: null,
			},
			{
				status: 502,
				body: '<html>502 Bad Gateway</html>',
				headers: { origin: expectedOrigin, 'content-type': 'text/html' },
				expectedError: 'upstream-compose-error',
				expectedMessage: 'Composer upstream request failed.',
				expectedRetryAfter: null,
			},
		];

		for (const testCase of upstreamCases) {
			const response = await respondToUiComposeRequest({
				expectedOrigin,
				request: new Request('https://auth.example.invalid/api/ui/compose', {
					method: 'POST',
					headers: { origin: expectedOrigin, 'content-type': 'application/json' },
					body: JSON.stringify(VALID_BODY),
				}),
				readAccount: async () => ({
					userId: 'person-1',
					factorPage: 'confirmed',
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
					headers: {
						origin: expectedOrigin,
						'content-type': 'application/x-ndjson; charset=utf-8',
					},
				}),
		);
		const readAccount = async (): Promise<{
			readonly userId: string;
			readonly factorPage: 'confirmed';
			readonly activeOrganization: { readonly organizationId: string };
		}> => ({
			userId: 'person-415',
			factorPage: 'confirmed',
			activeOrganization: { organizationId: 'org-1' },
		});

		for (let attempt = 0; attempt < 5; attempt += 1) {
			const rejected = await respondToUiComposeRequest({
				expectedOrigin,
				request: new Request('https://auth.example.invalid/api/ui/compose', {
					method: 'POST',
					headers: { origin: expectedOrigin, 'content-type': 'text/plain' },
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
				expectedOrigin,
				request: new Request('https://auth.example.invalid/api/ui/compose', {
					method: 'POST',
					headers: { origin: expectedOrigin, 'content-type': 'application/json' },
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
			expectedOrigin,
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { origin: expectedOrigin, 'content-type': 'application/json' },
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
			expectedOrigin,
			request: new Request('https://auth.example.invalid/api/ui/compose', {
				method: 'POST',
				headers: { origin: expectedOrigin, 'content-type': 'application/json' },
				body: JSON.stringify(VALID_BODY),
			}),
			readAccount: async () => ({
				userId: 'person-1',
				factorPage: 'confirmed',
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
