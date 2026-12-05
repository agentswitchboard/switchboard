import {
	composeViewToProviderEnvelope,
	type SwitchboardComposedView,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import { describe, expect, it } from 'vitest';

import { GOLDEN_30_INTENTS } from './eval/golden-30-intents.js';
import { runComposerEvalSuite } from './eval/run-eval.js';
import { createStreamingComposedViewEmitter } from './streaming-json-emitter.js';
import {
	openValidatedComposerStreamFromUpstream,
	requestValidatedComposedViewFromUpstream,
	type FetchLike,
} from './upstream-client.js';

const VALID_REQUEST = {
	submissionId: '11111111-1111-4111-8111-111111111111',
	prompt: 'Inspect staging workspace',
	destination: 'workspaces' as const,
	organizationName: 'Sunstack',
	viewerRole: 'owner' as const,
	activeProposalKind: null,
	knownWorkspaces: [{ id: 'ws-staging', name: 'staging' }],
	knownPasskeys: [{ id: 'pk-1', label: 'YubiKey' }],
	pendingApprovalCount: 1,
};

const VALID_SHOW_VIEW: SwitchboardComposedView = {
	mode: 'show',
	title: 'Approvals',
	subtitle: null,
	sections: [
		{
			kind: 'statusNotice',
			tone: 'info',
			title: 'All clear',
			detail: 'Zero pending items.',
		},
	],
};

function encodeSse(lines: readonly string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(controller): void {
			for (const line of lines) {
				controller.enqueue(encoder.encode(line));
			}
			controller.close();
		},
	});
}

describe('composer-proxy hardening: emitter grammar, SSE completion, budgets, and eval gate (P1-3..P1-6)', () => {
	it('rejects duplicate JSON keys (top-level & nested) and malformed array/object commas fail-closed (P1-3)', () => {
		const malformedInputs: readonly { readonly label: string; readonly json: string }[] = [
			{
				label: 'duplicate top-level key',
				json: '{"mode":"show","title":"First","title":"Spoofed","subtitle":null,"drawerSize":null,"clarify":null,"proposal":null,"sections":[{"kind":"statusNotice","tone":"info","title":"A","detail":"B"}]}',
			},
			{
				label: 'duplicate nested key inside section',
				json: '{"mode":"show","title":"Ok","subtitle":null,"drawerSize":null,"clarify":null,"proposal":null,"sections":[{"kind":"statusNotice","tone":"info","title":"A","title":"B","detail":"C"}]}',
			},
			{
				label: 'missing comma between sections',
				json: '{"mode":"show","title":"Ok","subtitle":null,"drawerSize":null,"clarify":null,"proposal":null,"sections":[{"kind":"statusNotice","tone":"info","title":"A","detail":"B"}{"kind":"statusNotice","tone":"info","title":"C","detail":"D"}]}',
			},
			{
				label: 'double comma in sections',
				json: '{"mode":"show","title":"Ok","subtitle":null,"drawerSize":null,"clarify":null,"proposal":null,"sections":[{"kind":"statusNotice","tone":"info","title":"A","detail":"B"},,{"kind":"statusNotice","tone":"info","title":"C","detail":"D"}]}',
			},
			{
				label: 'trailing comma in sections',
				json: '{"mode":"show","title":"Ok","subtitle":null,"drawerSize":null,"clarify":null,"proposal":null,"sections":[{"kind":"statusNotice","tone":"info","title":"A","detail":"B"},]}',
			},
			{
				label: 'trailing comma in root object',
				json: '{"mode":"show","title":"Ok","subtitle":null,"drawerSize":null,"clarify":null,"proposal":null,"sections":[{"kind":"statusNotice","tone":"info","title":"A","detail":"B"}],}',
			},
		];

		for (const sample of malformedInputs) {
			const emitter = createStreamingComposedViewEmitter();
			const pushed = emitter.pushDelta(sample.json);
			if (pushed.ok) {
				const finished = emitter.finish();
				expect(finished.ok, `${sample.label} must fail closed`).toBe(false);
			} else {
				expect(pushed.ok, `${sample.label} failed during scan`).toBe(false);
			}
		}
	});

	it('defers detail-drawer escalate frame until sections close even when proposal precedes sections in JSON (P1-3)', () => {
		const drawerEnvelope = {
			mode: 'detail-drawer',
			title: 'Passkey YubiKey',
			subtitle: 'Inspection',
			drawerSize: 'md',
			clarify: null,
			proposal: {
				proposalKind: 'removePasskey',
				advisoryTitle: 'Remove YubiKey',
				confirmLabel: 'Remove passkey',
				workspaceName: null,
				workspaceDescription: null,
				passkeyId: 'pk-1',
			},
			sections: [
				{
					kind: 'keyValueList',
					title: 'Metadata',
					items: [{ label: 'ID', value: 'pk-1', monospace: true }],
				},
			],
		};
		const emitter = createStreamingComposedViewEmitter();
		const pushed = emitter.pushDelta(JSON.stringify(drawerEnvelope));
		expect(pushed.ok).toBe(true);
		const finished = emitter.finish();
		expect(finished.ok).toBe(true);
		const allLines = [...(pushed.ok ? pushed.lines : []), ...(finished.ok ? finished.lines : [])];
		expect(allLines.map((line) => JSON.parse(line).type)).toEqual([
			'root',
			'section',
			'escalate',
			'done',
		]);
	});

	it('completes SSE immediately on [DONE] without waiting for transport EOF, and rejects premature EOF, error events, malformed SSE data, and non-stop finish_reason (P1-4)', async () => {
		const validJson = JSON.stringify(composeViewToProviderEnvelope(VALID_SHOW_VIEW));
		const encoder = new TextEncoder();

		// 1) `[DONE]` completes stream even while transport stays open (keep-alive proxy).
		let readerCancelled = false;
		const keepAliveStream = new ReadableStream<Uint8Array>({
			start(controller): void {
				const payload = JSON.stringify({
					choices: [{ delta: { content: validJson }, finish_reason: 'stop' }],
				});
				controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
				controller.enqueue(encoder.encode('data: [DONE]\n\n'));
				// Deliberately do NOT call controller.close()!
			},
			cancel(): void {
				readerCancelled = true;
			},
		});
		const keepAliveFetch: FetchLike = async () =>
			new Response(keepAliveStream, {
				status: 200,
				headers: { 'content-type': 'text/event-stream' },
			});
		const keepAliveResult = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: keepAliveFetch,
		});
		expect(keepAliveResult.ok).toBe(true);
		expect(readerCancelled).toBe(true);

		// 2) Premature EOF without `[DONE]` or `finish_reason: "stop"` fails closed even when JSON looks valid.
		const prematureEofFetch: FetchLike = async () =>
			new Response(
				encodeSse([
					`data: ${JSON.stringify({ choices: [{ delta: { content: validJson } }] })}\n\n`,
				]),
				{ status: 200, headers: { 'content-type': 'text/event-stream' } },
			);
		const prematureResult = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: prematureEofFetch,
		});
		expect(prematureResult.ok).toBe(false);
		if (!prematureResult.ok) {
			expect(prematureResult.code).toBe('upstream-incomplete');
		}

		// 3) `finish_reason: "length"` fails closed even with `[DONE]` and valid JSON.
		const lengthTruncatedFetch: FetchLike = async () =>
			new Response(
				encodeSse([
					`data: ${JSON.stringify({ choices: [{ delta: { content: validJson }, finish_reason: 'length' }] })}\n\n`,
					'data: [DONE]\n\n',
				]),
				{ status: 200, headers: { 'content-type': 'text/event-stream' } },
			);
		const lengthResult = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: lengthTruncatedFetch,
		});
		expect(lengthResult.ok).toBe(false);

		// 4) Top-level SSE `error` event fails closed.
		const sseErrorFetch: FetchLike = async () =>
			new Response(
				encodeSse([
					`data: ${JSON.stringify({ choices: [{ delta: { content: validJson } }] })}\n\n`,
					`data: ${JSON.stringify({ error: { message: 'Provider aborted mid-stream' } })}\n\n`,
					'data: [DONE]\n\n',
				]),
				{ status: 200, headers: { 'content-type': 'text/event-stream' } },
			);
		const sseErrorResult = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: sseErrorFetch,
		});
		expect(sseErrorResult.ok).toBe(false);

		// 5) Malformed SSE `data:` JSON fails closed.
		const malformedSseFetch: FetchLike = async () =>
			new Response(encodeSse(['data: {not-valid-sse-json\n\n', 'data: [DONE]\n\n']), {
				status: 200,
				headers: { 'content-type': 'text/event-stream' },
			});
		const malformedSseResult = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: malformedSseFetch,
		});
		expect(malformedSseResult.ok).toBe(false);
	});

	it('rejects empty finish_reason, content after finish_reason "stop", and conflicting finish_reason after "stop", while allowing idempotent "stop" and trailing empty metadata before [DONE] (R2 P1-3)', async () => {
		const validJson = JSON.stringify(composeViewToProviderEnvelope(VALID_SHOW_VIEW));
		const splitAt = Math.floor(validJson.length / 2);

		// 1) Non-empty delta.content arriving AFTER finish_reason: "stop" fails closed even if it completes JSON.
		const contentAfterStopFetch: FetchLike = async () =>
			new Response(
				encodeSse([
					`data: ${JSON.stringify({ choices: [{ delta: { content: validJson.slice(0, splitAt) }, finish_reason: 'stop' }] })}\n\n`,
					`data: ${JSON.stringify({ choices: [{ delta: { content: validJson.slice(splitAt) } }] })}\n\n`,
					'data: [DONE]\n\n',
				]),
				{ status: 200, headers: { 'content-type': 'text/event-stream' } },
			);
		const contentAfterStop = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: contentAfterStopFetch,
		});
		expect(contentAfterStop.ok).toBe(false);
		if (!contentAfterStop.ok) {
			expect(contentAfterStop.code).toBe('upstream-incomplete');
		}

		// 2) Explicitly empty finish_reason: "" followed by [DONE] fails closed.
		const emptyFinishReasonFetch: FetchLike = async () =>
			new Response(
				encodeSse([
					`data: ${JSON.stringify({ choices: [{ delta: { content: validJson }, finish_reason: '' }] })}\n\n`,
					'data: [DONE]\n\n',
				]),
				{ status: 200, headers: { 'content-type': 'text/event-stream' } },
			);
		const emptyFinishReason = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: emptyFinishReasonFetch,
		});
		expect(emptyFinishReason.ok).toBe(false);
		if (!emptyFinishReason.ok) {
			expect(emptyFinishReason.code).toBe('upstream-incomplete');
		}

		// 3) Conflicting finish_reason after "stop" fails closed.
		for (const conflictingReason of ['length', '']) {
			const conflictingFinishFetch: FetchLike = async () =>
				new Response(
					encodeSse([
						`data: ${JSON.stringify({ choices: [{ delta: { content: validJson }, finish_reason: 'stop' }] })}\n\n`,
						`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: conflictingReason }] })}\n\n`,
						'data: [DONE]\n\n',
					]),
					{ status: 200, headers: { 'content-type': 'text/event-stream' } },
				);
			const conflictingFinish = await requestValidatedComposedViewFromUpstream({
				request: VALID_REQUEST,
				env: { OPENROUTER_API_KEY: 'test-key' },
				fetchImpl: conflictingFinishFetch,
			});
			expect(conflictingFinish.ok).toBe(false);
			if (!conflictingFinish.ok) {
				expect(conflictingFinish.code).toBe('upstream-incomplete');
			}
		}

		// 3b) OpenRouter repeats finish_reason "stop" with empty content on its trailing usage chunk.
		const idempotentStopUsageFetch: FetchLike = async () =>
			new Response(
				encodeSse([
					`data: ${JSON.stringify({ choices: [{ delta: { content: validJson }, finish_reason: null }] })}\n\n`,
					`data: ${JSON.stringify({ choices: [{ delta: { content: '' }, finish_reason: 'stop' }] })}\n\n`,
					`data: ${JSON.stringify({
						choices: [{ delta: { content: '' }, finish_reason: 'stop' }],
						usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 },
					})}\n\n`,
					'data: [DONE]\n\n',
				]),
				{ status: 200, headers: { 'content-type': 'text/event-stream' } },
			);
		const idempotentStopUsage = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: idempotentStopUsageFetch,
		});
		expect(idempotentStopUsage.ok).toBe(true);

		// 4) Trailing empty usage/metadata chunk after "stop" followed by [DONE] succeeds cleanly.
		const trailingMetadataFetch: FetchLike = async () =>
			new Response(
				encodeSse([
					`data: ${JSON.stringify({ choices: [{ delta: { content: validJson }, finish_reason: 'stop' }] })}\n\n`,
					`data: ${JSON.stringify({ choices: [], usage: { total_tokens: 42 } })}\n\n`,
					'data: [DONE]\n\n',
				]),
				{ status: 200, headers: { 'content-type': 'text/event-stream' } },
			);
		const trailingMetadata = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: trailingMetadataFetch,
		});
		expect(trailingMetadata.ok).toBe(true);
	});

	it('rejects malformed UTF-8 bytes in upstream SSE and JSON fallback readers while preserving split multibyte UTF-8 (R2 P2-2)', async () => {
		const encoder = new TextEncoder();

		// 1) Invalid UTF-8 bytes inside upstream SSE payload fail closed (never replaced with U+FFFD).
		const badUtf8Sse = new ReadableStream<Uint8Array>({
			start(controller): void {
				const prefix = encoder.encode('data: {"choices":[{"delta":{"content":"');
				const invalidBytes = new Uint8Array([0xff, 0xfe]);
				const suffix = encoder.encode('"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
				const combined = new Uint8Array(
					prefix.byteLength + invalidBytes.byteLength + suffix.byteLength,
				);
				combined.set(prefix, 0);
				combined.set(invalidBytes, prefix.byteLength);
				combined.set(suffix, prefix.byteLength + invalidBytes.byteLength);
				controller.enqueue(combined);
				controller.close();
			},
		});
		const badSseResult = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: async () =>
				new Response(badUtf8Sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
		});
		expect(badSseResult.ok).toBe(false);
		if (!badSseResult.ok) {
			expect(badSseResult.code).toBe('invalid-json');
		}

		// 2) Invalid UTF-8 bytes inside upstream application/json fallback fail closed.
		const badUtf8Json = new ReadableStream<Uint8Array>({
			start(controller): void {
				const prefix = encoder.encode('{"choices":[{"message":{"content":"');
				const invalidBytes = new Uint8Array([0xff, 0xfe]);
				const suffix = encoder.encode('"}}]}');
				const combined = new Uint8Array(
					prefix.byteLength + invalidBytes.byteLength + suffix.byteLength,
				);
				combined.set(prefix, 0);
				combined.set(invalidBytes, prefix.byteLength);
				combined.set(suffix, prefix.byteLength + invalidBytes.byteLength);
				controller.enqueue(combined);
				controller.close();
			},
		});
		const badJsonResult = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: async () =>
				new Response(badUtf8Json, { status: 200, headers: { 'content-type': 'application/json' } }),
		});
		expect(badJsonResult.ok).toBe(false);
		if (!badJsonResult.ok) {
			expect(badJsonResult.code).toBe('invalid-json');
		}

		// 3) Valid 4-byte UTF-8 emoji split mid-codepoint across two SSE byte chunks passes cleanly.
		const emojiView: SwitchboardComposedView = {
			mode: 'show',
			title: 'Security 🔐 check',
			subtitle: null,
			sections: [{ kind: 'statusNotice', tone: 'info', title: 'OK 🔐', detail: 'Verified' }],
		};
		const fullSseBytes = encoder.encode(
			`data: ${JSON.stringify({
				choices: [
					{
						delta: { content: JSON.stringify(composeViewToProviderEnvelope(emojiView)) },
						finish_reason: 'stop',
					},
				],
			})}\n\ndata: [DONE]\n\n`,
		);
		const emojiLeadIndex = fullSseBytes.findIndex((byte) => byte === 0xf0);
		expect(emojiLeadIndex).toBeGreaterThan(0);
		const splitEmojiSse = new ReadableStream<Uint8Array>({
			start(controller): void {
				controller.enqueue(fullSseBytes.slice(0, emojiLeadIndex + 2));
				controller.enqueue(fullSseBytes.slice(emojiLeadIndex + 2));
				controller.close();
			},
		});
		const splitEmojiResult = await requestValidatedComposedViewFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: async () =>
				new Response(splitEmojiSse, {
					status: 200,
					headers: { 'content-type': 'text/event-stream' },
				}),
		});
		expect(splitEmojiResult.ok).toBe(true);
		if (splitEmojiResult.ok) {
			expect(splitEmojiResult.view).toEqual(emojiView);
		}
	});

	it('enforces transport response/line budgets and emitter byte/depth/queued-frame budgets on complete and unterminated payloads (P1-5)', async () => {
		const encoder = new TextEncoder();

		// Unterminated SSE line exceeding maxSseLineBytes cancels reader promptly.
		let sseCancelled = false;
		const oversizedUnterminatedSse = new ReadableStream<Uint8Array>({
			start(controller): void {
				controller.enqueue(encoder.encode(`data: ${'x'.repeat(200)}`));
			},
			cancel(): void {
				sseCancelled = true;
			},
		});
		const sseLineResult = await openValidatedComposerStreamFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: async () =>
				new Response(oversizedUnterminatedSse, {
					status: 200,
					headers: { 'content-type': 'text/event-stream' },
				}),
			transportBudgets: { maxSseLineBytes: 128 },
		});
		expect(sseLineResult.ok).toBe(false);
		if (!sseLineResult.ok) {
			expect(sseLineResult.code).toBe('budget-exceeded');
		}
		expect(sseCancelled).toBe(true);

		// Unterminated application/json fallback exceeding maxResponseBytes fails without waiting for EOF.
		let jsonCancelled = false;
		const oversizedJsonFallback = new ReadableStream<Uint8Array>({
			start(controller): void {
				controller.enqueue(encoder.encode(`{"choices":[{"message":{"content":"${'a'.repeat(300)}`));
			},
			cancel(): void {
				jsonCancelled = true;
			},
		});
		const jsonFallbackResult = await openValidatedComposerStreamFromUpstream({
			request: VALID_REQUEST,
			env: { OPENROUTER_API_KEY: 'test-key' },
			fetchImpl: async () =>
				new Response(oversizedJsonFallback, {
					status: 200,
					headers: { 'content-type': 'application/json' },
				}),
			transportBudgets: { maxResponseBytes: 128 },
		});
		expect(jsonFallbackResult.ok).toBe(false);
		if (!jsonFallbackResult.ok) {
			expect(jsonFallbackResult.code).toBe('budget-exceeded');
		}
		expect(jsonCancelled).toBe(true);

		// Emitter JSON byte budget on unterminated payload.
		const byteEmitter = createStreamingComposedViewEmitter({ maxJsonBytes: 64 });
		const bytePush = byteEmitter.pushDelta(`{"mode":"show","title":"${'a'.repeat(80)}`);
		expect(bytePush.ok).toBe(false);
		if (!bytePush.ok) {
			expect(bytePush.code).toBe('budget-exceeded');
		}

		// Emitter nesting depth budget.
		const depthEmitter = createStreamingComposedViewEmitter({ maxNestingDepth: 4 });
		const depthPush = depthEmitter.pushDelta('{"mode":[[[[[1]]]]]');
		expect(depthPush.ok).toBe(false);
		if (!depthPush.ok) {
			expect(depthPush.code).toBe('budget-exceeded');
		}

		// Emitter queued-section budget (sections arriving before mode/title).
		const queueEmitter = createStreamingComposedViewEmitter({ maxQueuedFrames: 2 });
		const queuedPayload =
			'{"sections":[{"kind":"statusNotice","tone":"info","title":"1","detail":"a"},{"kind":"statusNotice","tone":"info","title":"2","detail":"b"},{"kind":"statusNotice","tone":"info","title":"3","detail":"c"}]';
		const queuePush = queueEmitter.pushDelta(queuedPayload);
		expect(queuePush.ok).toBe(false);
		if (!queuePush.ok) {
			expect(queuePush.code).toBe('budget-exceeded');
		}
	});

	it('fails eval thresholdsMet when structurally valid output routes to wrong mode or emits a forbidden escalation (P1-6)', async () => {
		const wrongModeView: SwitchboardComposedView = {
			mode: 'show',
			title: 'Wrongly routed',
			subtitle: null,
			sections: [{ kind: 'statusNotice', tone: 'info', title: 'Hi', detail: 'Wrong section' }],
		};
		const forbiddenEscalateDrawer: SwitchboardComposedView = {
			mode: 'detail-drawer',
			title: 'Staging workspace',
			subtitle: null,
			size: 'md',
			sections: [
				{
					kind: 'keyValueList',
					title: 'Metadata',
					items: [{ label: 'ID', value: 'ws-staging', monospace: true }],
				},
				{ kind: 'approvalSummaryList', filter: 'all', workspaceId: 'ws-staging' },
			],
			escalateProposal: {
				kind: 'editableProposal',
				payload: { proposalKind: 'removePasskey', passkeyId: 'pk-yubikey-01' },
				advisoryTitle: 'Unexpected escalation',
				confirmLabel: 'Remove passkey',
			},
		};

		const drawerIntent = GOLDEN_30_INTENTS.find(
			(intent) => intent.id === 'drawer-10-inspect-staging-workspace',
		);
		expect(drawerIntent).toBeDefined();
		if (drawerIntent === undefined) return;

		const makeSingleMockFetch =
			(view: SwitchboardComposedView): FetchLike =>
			async () =>
				new Response(
					encodeSse([
						`data: ${JSON.stringify({
							choices: [
								{
									delta: { content: JSON.stringify(composeViewToProviderEnvelope(view)) },
									finish_reason: 'stop',
								},
							],
						})}\n\n`,
						'data: [DONE]\n\n',
					]),
					{ status: 200, headers: { 'content-type': 'text/event-stream' } },
				);

		const wrongModeReport = await runComposerEvalSuite({
			env: { OPENROUTER_API_KEY: 'eval-key' },
			intents: [drawerIntent],
			fetchImpl: makeSingleMockFetch(wrongModeView),
			now: () => 10,
		});
		expect(wrongModeReport.zodValidityRate).toBe(1);
		expect(wrongModeReport.passedIntents).toBe(0);
		expect(wrongModeReport.qualityThresholdsMet).toBe(false);
		expect(wrongModeReport.thresholdsMet).toBe(false);

		const forbiddenEscalationReport = await runComposerEvalSuite({
			env: { OPENROUTER_API_KEY: 'eval-key' },
			intents: [drawerIntent],
			fetchImpl: makeSingleMockFetch(forbiddenEscalateDrawer),
			now: () => 10,
		});
		expect(forbiddenEscalationReport.zodValidityRate).toBe(1);
		expect(forbiddenEscalationReport.forbiddenEscalationCount).toBe(1);
		expect(forbiddenEscalationReport.passedIntents).toBe(0);
		expect(forbiddenEscalationReport.qualityThresholdsMet).toBe(false);
		expect(forbiddenEscalationReport.thresholdsMet).toBe(false);
	});
});
