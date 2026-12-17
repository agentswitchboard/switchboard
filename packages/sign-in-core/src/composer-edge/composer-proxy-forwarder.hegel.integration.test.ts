import http from 'node:http';

import type { AgentLocationContext } from '@agent-collaboration/switchboard-auth-ui/catalog';
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { forwardComposeRequest, type ComposerEdgeSession } from './composer-proxy-forwarder';

const hegelSettings = {
	testCases: 80,
	seed: 20261204,
	derandomize: true,
	database: hegel.Database.disabled,
};

const VALID_COMPOSE_PAYLOAD = {
	submissionId: '11111111-1111-7111-8111-111111111111',
	prompt: 'Show pending approvals in staging',
	organizationName: 'Sunstack',
	viewerRole: 'owner' as const,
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

const SAMPLE_NDJSON = [
	JSON.stringify({
		type: 'root',
		mode: 'show',
		drawerSize: null,
	}),
	JSON.stringify({
		type: 'section',
		section: {
			kind: 'approvalSummaryList',
			filter: 'all',
			workspaceId: 'ws-staging',
		},
	}),
	JSON.stringify({ type: 'done' }),
].join('\n');

const FORBIDDEN_SENSITIVE_HEADERS = [
	'cookie',
	'authorization',
	'proxy-authorization',
	'x-auth-token',
	'x-api-key',
	'x-session-secret',
	'x-custom-client-header',
] as const;

const tokenGenerator = generators.text({
	alphabet: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-=',
	minSize: 4,
	maxSize: 24,
});

const extraHeaderGenerator = generators.record({
	name: generators.sampledFrom([
		'Cookie',
		'cookie',
		'Authorization',
		'authorization',
		'Proxy-Authorization',
		'X-Auth-Token',
		'X-Api-Key',
		'X-Session-Secret',
		'X-Custom-Client-Header',
	] as const),
	value: tokenGenerator,
});

const forwarderScenarioGenerator = generators.record({
	authenticated: generators.booleans(),
	rateLimited: generators.booleans(),
	cookieToken: tokenGenerator,
	bearerToken: tokenGenerator,
	extraHeaders: generators.arrays(extraHeaderGenerator, { minSize: 0, maxSize: 6 }),
});

function buildInboundHeaderEntries(scenario: {
	readonly cookieToken: string;
	readonly bearerToken: string;
	readonly extraHeaders: readonly { readonly name: string; readonly value: string }[];
}): readonly (readonly [string, string])[] {
	const entries: (readonly [string, string])[] = [
		['content-type', 'application/json'],
		['Cookie', `sb_session=${scenario.cookieToken}`],
		['Authorization', `Bearer ${scenario.bearerToken}`],
	];
	for (const header of scenario.extraHeaders) {
		entries.push([
			header.name,
			header.name.toLowerCase() === 'cookie'
				? `better-auth.session_token=${header.value}`
				: `Bearer ${header.value}`,
		]);
	}
	return entries;
}

describe('Tier 3 Hegel Integration PBT: composer-proxy-forwarder credential stripping & auth gating (R17 / V11)', () => {
	interface CapturedHttpRequest {
		readonly headers: http.IncomingHttpHeaders;
		readonly body: string;
	}

	let server: http.Server;
	let upstreamUrl: string;
	const capturedHttpRequests: CapturedHttpRequest[] = [];

	beforeAll(async () => {
		server = http.createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => {
				chunks.push(chunk);
			});
			req.on('end', () => {
				capturedHttpRequests.push({
					headers: { ...req.headers },
					body: Buffer.concat(chunks).toString('utf8'),
				});
				res.statusCode = 200;
				res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
				res.end(`${SAMPLE_NDJSON}\n`);
			});
		});

		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', () => {
				resolve();
			});
		});
		const address = server.address();
		if (address === null || typeof address === 'string') {
			throw new Error('Expected mock composer upstream server to bind a TCP port.');
		}
		upstreamUrl = `http://127.0.0.1:${String(address.port)}/compose`;
	});

	afterAll(async () => {
		await new Promise<void>((resolve, reject) => {
			server.close((error) => {
				if (error !== undefined && error !== null) {
					reject(error);
					return;
				}
				resolve();
			});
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
		const before = capturedHttpRequests.length;
		const response = await forwardComposeRequest({
			request,
			resolveSession: () => ({ userId: 'person', organizationId: 'org' }),
			checkRateLimit: () => ({ allowed: true }),
			upstream: { kind: 'http', upstreamUrl, fetchImpl: fetch },
		});
		expect(response.status).toBe(status);
		expect(await response.json()).toEqual({
			error: status === 413 ? 'payload-too-large' : 'invalid-json',
			message,
		});
		expect(capturedHttpRequests).toHaveLength(before);
	});

	it('strips EVERY Cookie, Authorization, and arbitrary inbound client header on Cloudflare Service Binding across generated header maps', async () => {
		let unauthCount = 0;
		let rateLimitedCount = 0;
		let forwardedCount = 0;
		await hegel.testAsync(async (tc) => {
			const scenario = tc.draw(forwarderScenarioGenerator);
			const inboundHeaders = buildInboundHeaderEntries(scenario);
			const captured: Request[] = [];

			const inboundRequest = new Request('https://auth.switchboard.test/api/ui/compose', {
				method: 'POST',
				headers: inboundHeaders,
				body: JSON.stringify(VALID_COMPOSE_PAYLOAD),
			});

			const response = await forwardComposeRequest({
				request: inboundRequest,
				resolveSession: () =>
					scenario.authenticated
						? ({ userId: 'usr-1', organizationId: 'org-1' } satisfies ComposerEdgeSession)
						: null,
				checkRateLimit: () =>
					scenario.rateLimited ? { allowed: false, retryAfterSeconds: 15 } : { allowed: true },
				upstream: {
					kind: 'service-binding',
					service: {
						fetch: async (outboundRequest) => {
							captured.push(outboundRequest);
							return new Response(`${SAMPLE_NDJSON}\n`, {
								status: 200,
								headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
							});
						},
					},
				},
			});

			expect(response.headers.get('cache-control')).toBe('no-store');

			if (!scenario.authenticated) {
				expect(response.status).toBe(401);
				expect(captured).toHaveLength(0);
				unauthCount += 1;
				return;
			}
			if (scenario.rateLimited) {
				expect(response.status).toBe(429);
				expect(response.headers.get('retry-after')).toBe('15');
				expect(captured).toHaveLength(0);
				rateLimitedCount += 1;
				return;
			}

			expect(response.status).toBe(200);
			expect(captured).toHaveLength(1);
			const outbound = captured[0];
			expect(outbound).toBeDefined();
			if (outbound !== undefined) {
				const headerKeys = [...outbound.headers.keys()].sort();
				expect(headerKeys).toEqual(['accept', 'content-type']);
				expect(outbound.headers.get('content-type')).toBe('application/json');
				expect(outbound.headers.get('accept')).toBe('application/x-ndjson');
				for (const forbidden of FORBIDDEN_SENSITIVE_HEADERS) {
					expect(outbound.headers.get(forbidden)).toBeNull();
				}
				const outboundBody = await outbound.json();
				expect(outboundBody).toEqual(VALID_COMPOSE_PAYLOAD);
			}
			const streamedText = await response.text();
			expect(streamedText.trim()).toBe(SAMPLE_NDJSON);
			forwardedCount += 1;
		}, hegelSettings);
		expect(unauthCount).toBeGreaterThan(0);
		expect(rateLimitedCount).toBeGreaterThan(0);
		expect(forwardedCount).toBeGreaterThan(0);
	});

	it('strips EVERY Cookie, Authorization, and arbitrary client header over a real Node loopback HTTP upstream', async () => {
		let unauthCount = 0;
		let forwardedCount = 0;
		await hegel.testAsync(
			async (tc) => {
				const scenario = tc.draw(forwarderScenarioGenerator);
				const inboundHeaders = buildInboundHeaderEntries(scenario);
				const beforeCount = capturedHttpRequests.length;

				const inboundRequest = new Request('https://auth.switchboard.test/api/ui/compose', {
					method: 'POST',
					headers: inboundHeaders,
					body: JSON.stringify(VALID_COMPOSE_PAYLOAD),
				});

				const response = await forwardComposeRequest({
					request: inboundRequest,
					resolveSession: () => (scenario.authenticated ? { userId: 'usr-node-1' } : null),
					checkRateLimit: () => ({ allowed: true }),
					upstream: {
						kind: 'http',
						upstreamUrl,
						fetchImpl: (outboundRequest) => fetch(outboundRequest),
					},
				});

				expect(response.headers.get('cache-control')).toBe('no-store');

				if (!scenario.authenticated) {
					expect(response.status).toBe(401);
					expect(capturedHttpRequests.length).toBe(beforeCount);
					unauthCount += 1;
					return;
				}

				expect(response.status).toBe(200);
				expect(capturedHttpRequests.length).toBe(beforeCount + 1);
				const latest = capturedHttpRequests.at(-1);
				expect(latest).toBeDefined();
				if (latest !== undefined) {
					for (const forbidden of FORBIDDEN_SENSITIVE_HEADERS) {
						expect(latest.headers[forbidden]).toBeUndefined();
					}
					expect(latest.headers['content-type']).toBe('application/json');
					expect(latest.headers.accept).toBe('application/x-ndjson');
					expect(JSON.parse(latest.body)).toEqual(VALID_COMPOSE_PAYLOAD);
				}
				const streamedText = await response.text();
				expect(streamedText.trim()).toBe(SAMPLE_NDJSON);
				forwardedCount += 1;
			},
			{ ...hegelSettings, testCases: 40 },
		);
		expect(unauthCount).toBeGreaterThan(0);
		expect(forwardedCount).toBeGreaterThan(0);
	});

	it('rejects invalid / unknown-key JSON with 400 and 0 upstream invocations', async () => {
		const beforeCount = capturedHttpRequests.length;
		const response = await forwardComposeRequest({
			request: new Request('https://auth.switchboard.test/api/ui/compose', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					cookie: 'session=secret',
					authorization: 'Bearer top-secret',
				},
				body: JSON.stringify({ ...VALID_COMPOSE_PAYLOAD, smuggledToken: 'secret' }),
			}),
			resolveSession: () => ({ userId: 'usr-1' }),
			checkRateLimit: () => ({ allowed: true }),
			upstream: {
				kind: 'http',
				upstreamUrl,
				fetchImpl: (outboundRequest) => fetch(outboundRequest),
			},
		});
		expect(response.status).toBe(400);
		expect(capturedHttpRequests.length).toBe(beforeCount);
	});
});

function summaries(
	threadCount: number,
	agentCount: number,
	name: string,
): Pick<AgentLocationContext, 'knownThreads' | 'knownLiveAgents'> {
	return {
		knownThreads: Array.from({ length: threadCount }, (_, index) => ({
			threadId: `thread-${index}`,
			workspaceId: 'w',
			title: name,
			state: index % 2 === 0 ? 'active' : 'archived',
		})),
		knownLiveAgents: Array.from({ length: agentCount }, (_, index) => ({
			actorId: `agent-${index}`,
			workspaceId: 'w',
			displayName: name,
			machineId: `machine-${index}`,
			liveness: index % 3 === 0 ? 'active' : index % 3 === 1 ? 'idle' : 'offline',
		})),
	};
}

async function checkForwarding(
	collections: {
		readonly knownThreads?: readonly unknown[];
		readonly knownLiveAgents?: readonly unknown[];
	},
	headers: HeadersInit,
	expected: 200 | 400,
): Promise<void> {
	const captured: Request[] = [];
	const body = {
		...VALID_COMPOSE_PAYLOAD,
		location: { ...VALID_COMPOSE_PAYLOAD.location, page: 'workspaces', ...collections },
	};
	const response = await forwardComposeRequest({
		request: new Request('https://auth.switchboard.test/api/ui/compose', {
			method: 'POST',
			headers,
			body: JSON.stringify(body),
		}),
		resolveSession: () => ({ userId: 'person' }),
		checkRateLimit: () => ({ allowed: true }),
		upstream: {
			kind: 'service-binding',
			service: {
				fetch: async (request) => {
					captured.push(request);
					return new Response(SAMPLE_NDJSON);
				},
			},
		},
	});
	expect(response.status).toBe(expected);
	if (expected === 400) {
		expect(captured).toHaveLength(0);
		expect(await response.json()).toMatchObject({ error: 'invalid-request' });
		return;
	}
	expect(captured).toHaveLength(1);
	const [outbound] = captured;
	if (!outbound) throw new Error('Missing forwarded request');
	expect([...outbound.headers.keys()].toSorted()).toEqual(['accept', 'content-type']);
	expect(await outbound.json()).toEqual(body);
}

describe('Board metadata at the authenticated compose edge', () => {
	const count = generators.integers({ minValue: 0, maxValue: 50 });
	const populated = generators.integers({ minValue: 1, maxValue: 50 });
	const label = generators.text({
		minSize: 1,
		maxSize: 120,
		alphabet: 'abcXYZ <>{}[]"/\\$0123456789é東京',
	});
	it('forwards bounded summaries exactly without client credentials', async () => {
		const headers = {
			'content-type': 'application/json',
			cookie: 'private',
			authorization: 'Bearer private',
		};
		await checkForwarding(summaries(0, 0, 'empty'), headers, 200);
		await checkForwarding(summaries(50, 50, 'x'.repeat(120)), headers, 200);
		let forwarded = 0;
		await hegel.testAsync(async (tc) => {
			const collections = summaries(tc.draw(count), tc.draw(count), tc.draw(label));
			await checkForwarding(
				collections,
				buildInboundHeaderEntries(tc.draw(forwarderScenarioGenerator)),
				200,
			);
			forwarded += 1;
		}, hegelSettings);
		expect(forwarded).toBeGreaterThan(0);
	});

	it('never forwards a 51st record or a hidden field in either collection', async () => {
		let rejected = 0;
		await hegel.testAsync(async (tc) => {
			const name = tc.draw(label);
			const items = summaries(tc.draw(populated), tc.draw(populated), name);
			const extraKey = tc.draw(
				generators.sampledFrom([
					'body',
					'markdown',
					'lastPostPreview',
					'sessionId',
					'secret',
					'token',
					'cookie',
				] as const),
			);
			const headers = buildInboundHeaderEntries(tc.draw(forwarderScenarioGenerator));
			const overLimit = summaries(51, 51, name);
			await checkForwarding({ knownThreads: overLimit.knownThreads }, headers, 400);
			await checkForwarding({ knownLiveAgents: overLimit.knownLiveAgents }, headers, 400);
			const malformed = (['knownThreads', 'knownLiveAgents'] as const).map((key) => {
				const records = items[key];
				const position = tc.draw(
					generators.integers({ minValue: 0, maxValue: records.length - 1 }),
				);
				return checkForwarding(
					{
						[key]: records.map((record, index) =>
							index === position ? { ...record, [extraKey]: 'private' } : record,
						),
					},
					headers,
					400,
				);
			});
			await Promise.all(malformed);
			rejected += 1;
		}, hegelSettings);
		expect(rejected).toBeGreaterThan(0);
	});
});
