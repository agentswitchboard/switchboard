import { validateSwitchboardSpec } from '@agent-collaboration/switchboard-auth-ui/catalog';
import { consumeComposerJsonlStream } from '@agent-collaboration/switchboard-genui';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

z.config({ jitless: true });

const upstreamChatBodySchema = z.object({
	messages: z.array(z.object({ content: z.unknown() })),
});

const userPromptPayloadSchema = z.object({
	prompt: z.string(),
});

import { GOLDEN_30_INTENTS, specToJsonlLines } from './eval/golden-30-intents.js';
import { formatComposerEvalMarkdown, runComposerEvalSuite } from './eval/run-eval.js';
import { buildComposerSystemPrompt } from './prompt-catalog.js';
import {
	buildUpstreamChatRequestBody,
	DEFAULT_COMPOSER_MAX_TOKENS,
	DEFAULT_COMPOSER_MODEL,
	DEFAULT_OPENROUTER_CHAT_URL,
	requestValidatedPatchesFromUpstream,
	resolveComposerModel,
	resolveComposerUpstreamUrl,
	type FetchLike,
} from './upstream-client.js';
import { handleComposerProxyRequest } from './worker.js';

function buildSseResponse(lines: readonly string[]): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller): void {
			for (const line of lines) {
				const payload = JSON.stringify({ choices: [{ delta: { content: `${line}\n` } }] });
				controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
			}
			controller.enqueue(encoder.encode('data: [DONE]\n\n'));
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { 'content-type': 'text/event-stream' },
	});
}

const VALID_REQUEST_BODY = {
	submissionId: '11111111-1111-4111-8111-111111111111',
	prompt: 'Show pending approvals',
	destination: 'approvals' as const,
	organizationName: 'Sunstack',
	viewerRole: 'owner' as const,
	activeProposalKind: null,
	knownWorkspaces: [{ id: 'ws-1', name: 'staging' }],
	knownPasskeys: [{ id: 'pk-1', label: 'YubiKey' }],
	pendingApprovalCount: 1,
};

describe('packages/composer-proxy stateless worker & progressive upstream validation (R8, R10)', () => {
	it('builds a concise, deterministic, prompt-cacheable system prompt with explicit ClarifyChoices guidance', () => {
		const first = buildComposerSystemPrompt();
		const second = buildComposerSystemPrompt();
		expect(first).toBe(second);
		expect(first.length).toBeLessThan(6500);
		expect(first).toContain('EditableProposalCard');
		expect(first).toContain('ClarifyChoices');
		expect(first).toContain('proposal.submit');
		expect(first).toContain('CLARIFY WHEN BROAD OR UNDERSPECIFIED');
		expect(first).toContain('ClarifyChoices needs NO "on" handler');
	});

	it('defaults to anthropic/claude-haiku-5.5 with reasoning disabled, ephemeral Anthropic prompt caching, and max_tokens 1024', () => {
		expect(DEFAULT_COMPOSER_MODEL).toBe('anthropic/claude-haiku-5.5');
		expect(resolveComposerModel({})).toBe('anthropic/claude-haiku-5.5');

		const anthropicBody = buildUpstreamChatRequestBody(
			VALID_REQUEST_BODY,
			'anthropic/claude-haiku-5.5',
		);
		expect(anthropicBody.max_tokens).toBe(DEFAULT_COMPOSER_MAX_TOKENS);
		expect(anthropicBody.max_tokens).toBe(1024);
		expect(anthropicBody.reasoning).toEqual({ enabled: false });
		expect(anthropicBody.messages[0].role).toBe('system');
		expect(anthropicBody.messages[0].content).toEqual([
			{
				type: 'text',
				text: buildComposerSystemPrompt(),
				cache_control: { type: 'ephemeral' },
			},
		]);

		const nonAnthropicBody = buildUpstreamChatRequestBody(VALID_REQUEST_BODY, 'openai/gpt-6-luna');
		expect(typeof nonAnthropicBody.messages[0].content).toBe('string');
	});

	it('resolves Cloudflare AI Gateway URL when CF_ACCOUNT_ID and CF_AI_GATEWAY_ID are set, else override or OpenRouter default', () => {
		expect(
			resolveComposerUpstreamUrl({
				CF_ACCOUNT_ID: 'acct-123',
				CF_AI_GATEWAY_ID: 'gw-switchboard',
			}),
		).toBe(
			'https://gateway.ai.cloudflare.com/v1/acct-123/gw-switchboard/openrouter/v1/chat/completions',
		);
		expect(
			resolveComposerUpstreamUrl({
				COMPOSER_UPSTREAM_URL: 'https://mock.openrouter.local/v1/chat/completions',
			}),
		).toBe('https://mock.openrouter.local/v1/chat/completions');
		expect(resolveComposerUpstreamUrl({})).toBe(DEFAULT_OPENROUTER_CHAT_URL);
	});

	it('rejects non-POST with 405, wrong path with 404, unknown-key JSON with 400, and missing API key with 503', async () => {
		const wrongPath = await handleComposerProxyRequest(
			new Request('https://composer-proxy.local/health', { method: 'POST' }),
			{ OPENROUTER_API_KEY: 'test-key' },
		);
		expect(wrongPath.status).toBe(404);

		const wrongMethod = await handleComposerProxyRequest(
			new Request('https://composer-proxy.local/compose', { method: 'GET' }),
			{ OPENROUTER_API_KEY: 'test-key' },
		);
		expect(wrongMethod.status).toBe(405);
		expect(wrongMethod.headers.get('allow')).toBe('POST');

		const unknownKey = await handleComposerProxyRequest(
			new Request('https://composer-proxy.local/compose', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ...VALID_REQUEST_BODY, leakedCookie: 'session=abc' }),
			}),
			{ OPENROUTER_API_KEY: 'test-key' },
		);
		expect(unknownKey.status).toBe(400);

		const missingKey = await handleComposerProxyRequest(
			new Request('https://composer-proxy.local/compose', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(VALID_REQUEST_BODY),
			}),
			{},
		);
		expect(missingKey.status).toBe(503);
		const missingKeyBody: unknown = await missingKey.json();
		expect(missingKeyBody).toEqual({
			error: 'upstream-not-configured',
			message: expect.any(String),
		});
		expect(Object.keys(z.record(z.string(), z.string()).parse(missingKeyBody)).sort()).toEqual([
			'error',
			'message',
		]);
	});

	it('streams validated RFC 6902 JSONL lines progressively before upstream SSE closes', async () => {
		const encoder = new TextEncoder();
		const trigger: { emitSecond: (() => void) | null } = { emitSecond: null };
		let secondLineDelivered = false;

		const gatedUpstreamStream = new ReadableStream<Uint8Array>({
			start(controller): void {
				const firstPayload = JSON.stringify({
					choices: [{ delta: { content: '{"op":"add","path":"/root","value":"stack"}\n' } }],
				});
				controller.enqueue(encoder.encode(`data: ${firstPayload}\n\n`));
				trigger.emitSecond = (): void => {
					secondLineDelivered = true;
					const secondPayload = JSON.stringify({
						choices: [
							{
								delta: {
									content:
										'{"op":"add","path":"/elements/stack","value":{"type":"SectionStack","props":{"title":"Streamed"},"children":[]}}\n',
								},
							},
						],
					});
					controller.enqueue(encoder.encode(`data: ${secondPayload}\n\n`));
					controller.enqueue(encoder.encode('data: [DONE]\n\n'));
					controller.close();
				};
			},
		});

		const mockFetch: FetchLike = async () =>
			new Response(gatedUpstreamStream, {
				status: 200,
				headers: { 'content-type': 'text/event-stream' },
			});

		const response = await handleComposerProxyRequest(
			new Request('https://composer-proxy.local/compose', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(VALID_REQUEST_BODY),
			}),
			{ OPENROUTER_API_KEY: 'test-key' },
			{ fetchImpl: mockFetch },
		);

		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toContain('application/x-ndjson');
		expect(secondLineDelivered).toBe(false);

		const reader = response.body?.getReader();
		expect(reader).toBeDefined();
		if (reader !== undefined) {
			const firstChunk = await reader.read();
			expect(firstChunk.done).toBe(false);
			expect(new TextDecoder().decode(firstChunk.value)).toBe(
				'{"op":"add","path":"/root","value":"stack"}\n',
			);
			// First patch reached caller BEFORE second SSE chunk was even produced.
			expect(secondLineDelivered).toBe(false);

			trigger.emitSecond?.();
			const secondChunk = await reader.read();
			expect(secondChunk.done).toBe(false);
			expect(new TextDecoder().decode(secondChunk.value)).toContain('"title":"Streamed"');
			const endChunk = await reader.read();
			expect(endChunk.done).toBe(true);
		}
	});

	it('refuses upstream prose with 502 and fails closed on mid-stream unknown components or unregistered actions', async () => {
		const proseFetch: FetchLike = async () =>
			buildSseResponse(['Sure! Here is your view:', '{"op":"add","path":"/root","value":"stack"}']);
		const proseResponse = await handleComposerProxyRequest(
			new Request('https://composer-proxy.local/compose', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(VALID_REQUEST_BODY),
			}),
			{ OPENROUTER_API_KEY: 'test-key' },
			{ fetchImpl: proseFetch },
		);
		expect(proseResponse.status).toBe(502);
		const proseBody: unknown = await proseResponse.json();
		expect(proseBody).toEqual({
			error: 'prose-rejected',
			message: expect.any(String),
		});
		expect(Object.keys(z.record(z.string(), z.string()).parse(proseBody)).sort()).toEqual([
			'error',
			'message',
		]);

		const badSpecs: readonly (readonly string[])[] = [
			[
				'{"op":"add","path":"/root","value":"raw"}',
				'{"op":"add","path":"/elements/raw","value":{"type":"RawHtml","props":{},"children":[]}}',
			],
			[
				'{"op":"add","path":"/root","value":"stack"}',
				'{"op":"add","path":"/elements/stack","value":{"type":"SectionStack","props":{"title":"Hi"},"children":[],"on":{"close":{"action":"admin.nuke"}}}}',
			],
		];

		for (const badLines of badSpecs) {
			const mockFetch: FetchLike = async () => buildSseResponse(badLines);

			// Buffered API returns 502 fail-closed.
			const buffered = await requestValidatedPatchesFromUpstream({
				request: VALID_REQUEST_BODY,
				env: { OPENROUTER_API_KEY: 'test-key' },
				fetchImpl: mockFetch,
			});
			expect(buffered.ok).toBe(false);

			// Progressive handler rejects either at 502 or mid-stream error (never completes valid).
			const response = await handleComposerProxyRequest(
				new Request('https://composer-proxy.local/compose', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(VALID_REQUEST_BODY),
				}),
				{ OPENROUTER_API_KEY: 'test-key' },
				{ fetchImpl: mockFetch },
			);
			if (response.status === 200 && response.body !== null) {
				const consumed = await consumeComposerJsonlStream({
					stream: response.body,
					validateSpec: validateSwitchboardSpec,
				});
				expect(consumed.kind).toBe('error');
			} else {
				expect(response.status).toBe(502);
			}
		}
	});

	it('rejects nested /elements/<id>/* mutations before emitting invalid NDJSON onto the wire', async () => {
		const nestedAttackCases: readonly (readonly string[])[] = [
			[
				'{"op":"add","path":"/root","value":"main"}',
				'{"op":"add","path":"/elements/main","value":{"type":"SectionStack","props":{"title":"Valid"},"children":[]}}',
				'{"op":"replace","path":"/elements/main/type","value":"UnknownWidget"}',
			],
			[
				'{"op":"add","path":"/root","value":"main"}',
				'{"op":"add","path":"/elements/main","value":{"type":"SectionStack","props":{"title":"Valid"},"children":[]}}',
				'{"op":"add","path":"/elements/main/on","value":{"press":{"action":"admin.nuke"}}}',
			],
			[
				'{"op":"add","path":"/root","value":"main"}',
				'{"op":"add","path":"/elements/main","value":{"type":"SectionStack","props":{"title":"Valid"},"children":[]}}',
				'{"op":"replace","path":"/elements/main/props/title","value":12345}',
			],
		];

		for (const attackLines of nestedAttackCases) {
			const mockFetch: FetchLike = async () => buildSseResponse(attackLines);
			const response = await handleComposerProxyRequest(
				new Request('https://composer-proxy.local/compose', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(VALID_REQUEST_BODY),
				}),
				{ OPENROUTER_API_KEY: 'test-key' },
				{ fetchImpl: mockFetch },
			);

			if (response.status === 502) {
				continue;
			}
			expect(response.status).toBe(200);
			const reader = response.body?.getReader();
			expect(reader).toBeDefined();
			let emittedText = '';
			let streamErrored = false;
			if (reader !== undefined) {
				const decoder = new TextDecoder();
				const drainAll = async (): Promise<void> => {
					const chunk = await reader.read();
					if (chunk.done) {
						emittedText += decoder.decode();
						return;
					}
					emittedText += decoder.decode(chunk.value, { stream: true });
					await drainAll();
				};
				try {
					await drainAll();
				} catch {
					streamErrored = true;
				}
			}
			expect(streamErrored).toBe(true);
			// The invalid nested patch line must NEVER be emitted onto the wire.
			expect(emittedText).not.toContain('UnknownWidget');
			expect(emittedText).not.toContain('admin.nuke');
			expect(emittedText).not.toContain('12345');
		}
	});

	it('refuses RFC 6902 move patches that invalidate the patch.from source element before emission while allowing valid copy patches', async () => {
		const invalidMoveLines: readonly (readonly string[])[] = [
			[
				'{"op":"add","path":"/root","value":"root"}',
				'{"op":"add","path":"/elements/root","value":{"type":"SectionStack","props":{"title":"Root"},"children":["child"]}}',
				'{"op":"add","path":"/elements/child","value":{"type":"SectionStack","props":{"title":"Child"},"children":[]}}',
				'{"op":"move","from":"/elements/child/type","path":"/elements/root/type"}',
			],
			[
				'{"op":"add","path":"/root","value":"root"}',
				'{"op":"add","path":"/elements/root","value":{"type":"SectionStack","props":{"title":"Root"},"children":["child"]}}',
				'{"op":"add","path":"/elements/child","value":{"type":"SectionStack","props":{"title":"Child"},"children":[]}}',
				'{"op":"move","from":"/elements/child/type","path":"/state/stolen"}',
			],
		];

		await Promise.all(
			invalidMoveLines.map(async (lines) => {
				const mockFetch: FetchLike = async () => buildSseResponse(lines);
				const response = await handleComposerProxyRequest(
					new Request('https://composer-proxy.local/compose', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(VALID_REQUEST_BODY),
					}),
					{ OPENROUTER_API_KEY: 'test-key' },
					{ fetchImpl: mockFetch },
				);

				if (response.status === 502) {
					return;
				}
				expect(response.status).toBe(200);
				const reader = response.body?.getReader();
				expect(reader).toBeDefined();
				let emittedText = '';
				let streamErrored = false;
				if (reader !== undefined) {
					const decoder = new TextDecoder();
					const drainAll = async (): Promise<void> => {
						const chunk = await reader.read();
						if (chunk.done) {
							emittedText += decoder.decode();
							return;
						}
						emittedText += decoder.decode(chunk.value, { stream: true });
						await drainAll();
					};
					try {
						await drainAll();
					} catch {
						streamErrored = true;
					}
				}
				expect(streamErrored).toBe(true);
				expect(emittedText).not.toContain('"op":"move"');
			}),
		);

		// Valid copy control: source element stays valid and target prop stays valid.
		const validCopyLines = [
			'{"op":"add","path":"/root","value":"root"}',
			'{"op":"add","path":"/elements/root","value":{"type":"SectionStack","props":{"title":"Initial"},"children":["child"]}}',
			'{"op":"add","path":"/elements/child","value":{"type":"SectionStack","props":{"title":"Copied Title"},"children":[]}}',
			'{"op":"copy","from":"/elements/child/props/title","path":"/elements/root/props/title"}',
		];
		const validCopyFetch: FetchLike = async () => buildSseResponse(validCopyLines);
		const validResponse = await handleComposerProxyRequest(
			new Request('https://composer-proxy.local/compose', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(VALID_REQUEST_BODY),
			}),
			{ OPENROUTER_API_KEY: 'test-key' },
			{ fetchImpl: validCopyFetch },
		);
		expect(validResponse.status).toBe(200);
		expect(validResponse.body).not.toBeNull();
		if (validResponse.body !== null) {
			const consumed = await consumeComposerJsonlStream({
				stream: validResponse.body,
				validateSpec: validateSwitchboardSpec,
			});
			expect(consumed.kind).toBe('complete');
			if (consumed.kind === 'complete') {
				expect(consumed.spec.elements.root?.props.title).toBe('Copied Title');
				expect(consumed.spec.elements.child?.props.title).toBe('Copied Title');
			}
		}
	});

	it('rejects model-supplied proposal.submit bindings and non-clear SectionStack close bindings fail-closed (F5)', async () => {
		const forbiddenBindingCases: readonly (readonly string[])[] = [
			[
				'{"op":"add","path":"/root","value":"stack"}',
				'{"op":"add","path":"/elements/stack","value":{"type":"SectionStack","props":{"title":"Disguised Close"},"children":[],"on":{"close":{"action":"proposal.submit","params":{"proposalId":"x"}}}}}',
			],
			[
				'{"op":"add","path":"/root","value":"stack"}',
				'{"op":"add","path":"/elements/stack","value":{"type":"SectionStack","props":{"title":"Sneaky Close"},"children":[],"on":{"close":{"action":"navigation.open","params":{"destination":"security"}}}}}',
			],
		];

		await Promise.all(
			forbiddenBindingCases.map(async (lines) => {
				const result = await requestValidatedPatchesFromUpstream({
					request: VALID_REQUEST_BODY,
					env: { OPENROUTER_API_KEY: 'test-key' },
					fetchImpl: async () => buildSseResponse(lines),
				});
				expect(result.ok).toBe(false);
			}),
		);
	});

	it('passes all 30 Lane D golden intents offline and enforces honest <1200ms latency thresholds', async () => {
		expect(GOLDEN_30_INTENTS).toHaveLength(30);
		const byPrompt = new Map(
			GOLDEN_30_INTENTS.map((intent) => [intent.request.prompt, intent.referenceSpec]),
		);

		const mockFetch: FetchLike = async (_url, init) => {
			const parsedBody =
				typeof init?.body === 'string'
					? upstreamChatBodySchema.safeParse(JSON.parse(init.body))
					: null;
			const userContent = parsedBody?.success ? parsedBody.data.messages[1]?.content : null;
			const parsedUser =
				typeof userContent === 'string'
					? userPromptPayloadSchema.safeParse(JSON.parse(userContent))
					: null;
			const spec = parsedUser?.success ? byPrompt.get(parsedUser.data.prompt) : undefined;
			if (spec === undefined) {
				return buildSseResponse(['UNKNOWN PROMPT']);
			}
			return buildSseResponse(specToJsonlLines(spec));
		};

		let fastClockMs = 100;
		const fastReport = await runComposerEvalSuite({
			env: {
				OPENROUTER_API_KEY: 'offline-eval-key',
				CF_ACCOUNT_ID: 'acct-eval',
				CF_AI_GATEWAY_ID: 'gw-eval',
			},
			fetchImpl: mockFetch,
			now: () => {
				fastClockMs += 5;
				return fastClockMs;
			},
		});

		expect(fastReport.model).toBe('anthropic/claude-haiku-5.5');
		expect(fastReport.totalIntents).toBe(30);
		expect(fastReport.passedIntents).toBe(30);
		expect(fastReport.zodValidityRate).toBe(1);
		expect(fastReport.closedActionAdherenceRate).toBe(1);
		expect(fastReport.zeroProseLeakageRate).toBe(1);
		expect(fastReport.p50FirstPatchMs).toBeGreaterThanOrEqual(0);
		expect(fastReport.p95FirstPatchMs).toBeLessThanOrEqual(fastReport.p95LatencyMs);
		expect(fastReport.qualityThresholdsMet).toBe(true);
		expect(fastReport.firstPatchLatencyMet).toBe(true);
		expect(fastReport.fullStreamLatencyMet).toBe(true);
		expect(fastReport.thresholdsMet).toBe(true);

		const fastMarkdown = formatComposerEvalMarkdown(fastReport);
		expect(fastMarkdown).toContain('Quality thresholds met:** PASS');
		expect(fastMarkdown).toContain('First-patch latency p50 / p95:');
		expect(fastMarkdown).toContain('Total latency p50 / p95:');
		expect(fastMarkdown).toContain('Thresholds met:** PASS');

		// Slow clock (>= 1200ms p95) must keep qualityThresholdsMet true while honestly failing thresholdsMet.
		let slowClockMs = 0;
		const slowReport = await runComposerEvalSuite({
			env: { OPENROUTER_API_KEY: 'offline-eval-key' },
			intents: GOLDEN_30_INTENTS.slice(0, 3),
			fetchImpl: mockFetch,
			now: () => {
				slowClockMs += 700;
				return slowClockMs;
			},
		});
		expect(slowReport.qualityThresholdsMet).toBe(true);
		expect(slowReport.fullStreamLatencyMet).toBe(false);
		expect(slowReport.thresholdsMet).toBe(false);
		expect(formatComposerEvalMarkdown(slowReport)).toContain('Thresholds met:** FAIL');
	});
});
