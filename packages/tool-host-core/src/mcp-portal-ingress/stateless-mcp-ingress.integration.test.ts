import { describe, expect, it } from 'vitest';

import {
	createRecordingVaultPort,
	legacyInitializeRequest,
	ManualApprovalClock,
	modernMcpRequest,
	sseFrameReader,
	type RecordingVaultPort,
} from '#tool-host-core/mcp-portal-ingress/portal-ingress-test-fixture';
import { unrelayableToolResultMessage } from '#tool-host-core/mcp-portal-ingress/portal-tool-surface';
import {
	createStatelessMcpIngress,
	portalIngressErrorCodes,
	type StatelessMcpIngress,
} from '#tool-host-core/mcp-portal-ingress/stateless-mcp-ingress';
import type { PortalToolDescriptor } from '#tool-host-core/mcp-portal-ingress/vault-dispatch-port';
import {
	approvalWaitErrorCodes,
	type ApprovalWaitJsonObject,
} from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';

/**
 * Component evidence for the pure ingress (Component A) at its injected Vault port: the
 * protocol gate, both tool modes, the B1 refusal mapping and the approval wait on the original
 * response. The composed hosts prove the same request shapes against the real Vault.
 */
const origin = 'https://portal.example.test';
const workspaceId = '01900000-0000-7000-8000-00000000f00d';
const callerTokenSentinel = 'caller-jwt-sentinel-7f3a';
const capabilitySentinel = 'pcv1.1.capability-sentinel.9c2e';
const startMs = 1_800_000_000_000;

const catalog: readonly PortalToolDescriptor[] = [
	{
		name: 'linear__create_issue',
		description: 'Create a Linear issue with a title and description.',
		inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
	},
	{
		name: 'linear__search_issues',
		description: 'Search Linear issues by text.',
		inputSchema: { type: 'object' },
	},
	{
		name: 'github__create_pull_request',
		description: 'Open a GitHub pull request.',
		inputSchema: { type: 'object' },
	},
	{ name: 'not a valid name', description: 'Dropped.', inputSchema: { type: 'object' } },
];

function setup(): {
	ingress: StatelessMcpIngress;
	vault: RecordingVaultPort;
	clock: ManualApprovalClock;
} {
	const vault = createRecordingVaultPort();
	const clock = new ManualApprovalClock(startMs);
	return { ingress: createStatelessMcpIngress({ vault, clock }), vault, clock };
}

async function jsonBody(response: Response): Promise<Record<string, unknown>> {
	const text = await response.text();
	expect(text).not.toContain(callerTokenSentinel);
	expect(text).not.toContain(capabilitySentinel);
	const parsed: unknown = JSON.parse(text);
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
		throw new Error(`expected a JSON object, got ${text}`);
	return Object.fromEntries(Object.entries(parsed));
}

function toolCall(name: string, args: Record<string, unknown>): Record<string, unknown> {
	return { name, arguments: args };
}

/**
 * Advances the wait one sleep at a time. `driveUntil` advances every sleep due at or before
 * `untilMs` and keeps the first later target, unadvanced, for the next call.
 */
function lockstepClockDriver(clock: ManualApprovalClock): {
	driveUntil(untilMs: number): Promise<void>;
	advanceCarried(): void;
} {
	let carried: number | null = null;
	const driveUntil = async (untilMs: number): Promise<void> => {
		const target = carried ?? (await clock.nextSleep());
		carried = null;
		if (target > untilMs) {
			carried = target;
			return;
		}
		clock.advanceTo(target);
		await driveUntil(untilMs);
	};
	return {
		driveUntil,
		advanceCarried: () => {
			if (carried === null) throw new Error('no carried sleep to advance');
			clock.advanceTo(carried);
			carried = null;
		},
	};
}

describe('stateless MCP 2026-07-28 ingress', () => {
	it('refuses a legacy initialize before the Vault is reached', async () => {
		const { ingress, vault } = setup();
		const response = await ingress.handle(
			legacyInitializeRequest({ origin, workspaceId, bearerToken: callerTokenSentinel }),
		);
		const body = await jsonBody(response);
		expect(response.status).toBe(400);
		expect(body).toMatchObject({ error: { data: { supported: ['2026-07-28'] } } });
		expect(vault.listCalls).toHaveLength(0);
		expect(vault.startCalls).toHaveLength(0);
	});

	it('refuses a request without a bearer token and an unknown route', async () => {
		const { ingress, vault } = setup();
		const anonymous = await ingress.handle(
			modernMcpRequest({ origin, workspaceId, method: 'tools/list', query: '?tools=direct' }),
		);
		expect(anonymous.status).toBe(401);
		expect(anonymous.headers.get('www-authenticate')).toBe('Bearer');
		const unknownRoute = await ingress.handle(
			modernMcpRequest({
				origin,
				workspaceId: 'not-a-workspace',
				method: 'tools/list',
				bearerToken: callerTokenSentinel,
			}),
		);
		expect(unknownRoute.status).toBe(404);
		expect(vault.listCalls).toHaveLength(0);
	});

	it('lists direct tools as <alias>__<tool> from the Vault, forwarding the raw caller token', async () => {
		const { ingress, vault } = setup();
		vault.listResponder = () => ({ kind: 'listed', tools: catalog });
		const response = await ingress.handle(
			modernMcpRequest({
				origin,
				workspaceId,
				method: 'tools/list',
				query: '?tools=direct',
				bearerToken: callerTokenSentinel,
			}),
		);
		const body = await jsonBody(response);
		expect(response.status).toBe(200);
		expect(body['result']).toMatchObject({
			tools: [
				{ name: 'linear__create_issue' },
				{ name: 'linear__search_issues' },
				{ name: 'github__create_pull_request' },
			],
		});
		expect(vault.listCalls).toEqual([{ workspaceId, callerToken: callerTokenSentinel }]);
	});

	it('maps a Vault caller refusal to a JSON-RPC error without echoing the token', async () => {
		const { ingress, vault } = setup();
		vault.listResponder = () => ({
			kind: 'refused',
			code: 'unauthenticated',
			message: 'Caller authentication is unavailable.',
		});
		vault.startResponder = () => ({
			kind: 'refused',
			code: 'unauthenticated',
			message: 'Caller authentication is unavailable.',
		});
		const listed = await jsonBody(
			await ingress.handle(
				modernMcpRequest({
					origin,
					workspaceId,
					method: 'tools/list',
					query: '?tools=direct',
					bearerToken: callerTokenSentinel,
				}),
			),
		);
		expect(listed['error']).toMatchObject({
			code: portalIngressErrorCodes.callerRefused,
			data: { code: 'unauthenticated' },
		});
		const called = await jsonBody(
			await ingress.handle(
				modernMcpRequest({
					origin,
					workspaceId,
					method: 'tools/call',
					query: '?tools=direct',
					bearerToken: callerTokenSentinel,
					params: toolCall('linear__create_issue', { title: 'x' }),
				}),
			),
		);
		expect(called['error']).toMatchObject({
			code: portalIngressErrorCodes.callerRefused,
			data: { code: 'unauthenticated' },
		});
		expect(vault.pollCalls).toHaveLength(0);
	});

	it('serves indirect mode as bounded BM25 search, describe and call meta-tools', async () => {
		const { ingress, vault } = setup();
		vault.listResponder = () => ({ kind: 'listed', tools: catalog });
		vault.startResponder = () => ({
			kind: 'completed',
			result: { content: [{ type: 'text', text: 'created LIN-1' }] },
		});
		const request = (method: string, params: Record<string, unknown> = {}): Request =>
			modernMcpRequest({ origin, workspaceId, method, params, bearerToken: callerTokenSentinel });

		const listed = await jsonBody(await ingress.handle(request('tools/list')));
		expect(listed['result']).toMatchObject({
			tools: [{ name: 'search_tools' }, { name: 'describe_tool' }, { name: 'call_tool' }],
		});
		const searched = await jsonBody(
			await ingress.handle(
				request('tools/call', toolCall('search_tools', { query: 'search issues', limit: 1 })),
			),
		);
		expect(searched['result']).toMatchObject({
			content: [
				{
					type: 'text',
					text: JSON.stringify({
						tools: [
							{ name: 'linear__search_issues', description: 'Search Linear issues by text.' },
						],
					}),
				},
			],
		});
		const described = await jsonBody(
			await ingress.handle(
				request('tools/call', toolCall('describe_tool', { name: 'linear__create_issue' })),
			),
		);
		expect(JSON.stringify(described['result'])).toContain('\\"title\\"');
		const called = await jsonBody(
			await ingress.handle(
				request(
					'tools/call',
					toolCall('call_tool', { name: 'linear__create_issue', arguments: { title: 'Bug' } }),
				),
			),
		);
		expect(called['result']).toMatchObject({ content: [{ type: 'text', text: 'created LIN-1' }] });
		expect(vault.startCalls).toEqual([
			{
				workspaceId,
				callerToken: callerTokenSentinel,
				toolName: 'linear__create_issue',
				arguments: { title: 'Bug' },
				operationKey: null,
			},
		]);
		const unknown = await jsonBody(
			await ingress.handle(request('tools/call', toolCall('linear__create_issue', {}))),
		);
		expect(unknown['error']).toMatchObject({ code: portalIngressErrorCodes.unknownTool });
	});

	it('exposes every Central-valid McpToolName suffix and refuses control-character or over-128-byte names', async () => {
		const { ingress, vault } = setup();
		const slashName = 'linear__search/issues';
		// 64 two-byte characters: 128 UTF-8 bytes, the inclusive bound.
		const multibyteAtBound = `linear__${'é'.repeat(64)}`;
		const controlCharacter = 'linear__search\u0007issues';
		const oversizedAscii = `linear__${'x'.repeat(129)}`;
		// 65 characters but 130 bytes: the bound counts UTF-8 bytes, not characters.
		const oversizedMultibyte = `linear__${'é'.repeat(65)}`;
		vault.listResponder = () => ({
			kind: 'listed',
			tools: [
				slashName,
				multibyteAtBound,
				controlCharacter,
				oversizedAscii,
				oversizedMultibyte,
			].map((name) => ({ name, description: `Tool ${name}.`, inputSchema: { type: 'object' } })),
		});
		vault.startResponder = () => ({
			kind: 'completed',
			result: { content: [{ type: 'text', text: 'searched' }] },
		});
		const request = (
			query: string,
			method: string,
			params: Record<string, unknown> = {},
		): Request =>
			modernMcpRequest({
				origin,
				workspaceId,
				method,
				query,
				params,
				bearerToken: callerTokenSentinel,
			});

		const listed = await jsonBody(await ingress.handle(request('?tools=direct', 'tools/list')));
		expect(listed['result']).toMatchObject({
			tools: [slashName, multibyteAtBound].map((name) => ({
				name,
				description: `Tool ${name}.`,
				inputSchema: { type: 'object' },
			})),
		});
		const described = await jsonBody(
			await ingress.handle(
				request('', 'tools/call', toolCall('describe_tool', { name: slashName })),
			),
		);
		expect(JSON.stringify(described['result'])).toContain(`Tool ${slashName}.`);
		const calledIndirect = await jsonBody(
			await ingress.handle(
				request(
					'',
					'tools/call',
					toolCall('call_tool', { name: slashName, arguments: { q: 'a' } }),
				),
			),
		);
		expect(calledIndirect['result']).toMatchObject({ content: [{ text: 'searched' }] });
		const calledDirect = await jsonBody(
			await ingress.handle(request('?tools=direct', 'tools/call', toolCall(slashName, { q: 'b' }))),
		);
		expect(calledDirect['result']).toMatchObject({ content: [{ text: 'searched' }] });
		expect(vault.startCalls.map((call) => [call.toolName, call.arguments])).toEqual([
			[slashName, { q: 'a' }],
			[slashName, { q: 'b' }],
		]);

		for (const refusedName of [controlCharacter, oversizedAscii, oversizedMultibyte]) {
			const direct = await jsonBody(
				await ingress.handle(request('?tools=direct', 'tools/call', toolCall(refusedName, {}))),
			);
			expect(direct['error']).toMatchObject({ code: portalIngressErrorCodes.unknownTool });
			const indirect = await jsonBody(
				await ingress.handle(
					request('', 'tools/call', toolCall('call_tool', { name: refusedName, arguments: {} })),
				),
			);
			expect(indirect['result']).toMatchObject({ isError: true });
		}
		expect(vault.startCalls).toHaveLength(2);
	});

	it.each<{ readonly name: string; readonly upstream: ApprovalWaitJsonObject }>([
		{
			name: 'an embedded resource block',
			upstream: {
				content: [
					{ type: 'resource', resource: { uri: 'https://example.test/report', text: 'report' } },
				],
			},
		},
		{
			name: 'non-object structuredContent',
			upstream: { content: [], structuredContent: [1, 2] },
		},
		{
			name: 'text block annotations',
			upstream: {
				content: [
					{ type: 'text', text: 'report', annotations: { audience: ['user'], priority: 0.9 } },
				],
			},
		},
	])('relays a CallToolResult with $name verbatim', async ({ upstream }) => {
		const { ingress, vault } = setup();
		vault.startResponder = () => ({ kind: 'completed', result: upstream });
		const body = await jsonBody(
			await ingress.handle(
				modernMcpRequest({
					origin,
					workspaceId,
					method: 'tools/call',
					query: '?tools=direct',
					bearerToken: callerTokenSentinel,
					params: toolCall('linear__create_issue', {}),
				}),
			),
		);
		const result = body['result'];
		if (typeof result !== 'object' || result === null) throw new Error('expected a tool result');
		// Every field the upstream sent arrives unchanged, and nothing marks the call as failed.
		expect(
			Object.fromEntries(Object.keys(upstream).map((key) => [key, Reflect.get(result, key)])),
		).toEqual(upstream);
		expect(Reflect.get(result, 'isError')).toBeUndefined();
	});

	it('relays a payload that is not a CallToolResult as the safe error result', async () => {
		const { ingress, vault } = setup();
		vault.startResponder = () => ({ kind: 'completed', result: { content: 'not-an-array' } });
		const body = await jsonBody(
			await ingress.handle(
				modernMcpRequest({
					origin,
					workspaceId,
					method: 'tools/call',
					query: '?tools=direct',
					bearerToken: callerTokenSentinel,
					params: toolCall('linear__create_issue', {}),
				}),
			),
		);
		expect(body['result']).toMatchObject({
			content: [{ type: 'text', text: unrelayableToolResultMessage }],
			isError: true,
		});
	});

	it('streams progress live across a 360s approval wait, then answers the original request', async () => {
		const { ingress, vault, clock } = setup();
		const operationId = '01900000-0000-7000-8000-000000000a01';
		const pollTimestamps: number[] = [];
		vault.pollResponder = () => {
			pollTimestamps.push(clock.nowMs() - startMs);
			return { decision: 'pending' };
		};
		vault.startResponder = () => ({
			kind: 'pending',
			operationId,
			pollCapability: capabilitySentinel,
			expiresAtMs: startMs + 900_000,
		});
		const pending = ingress.handle(
			modernMcpRequest({
				origin,
				workspaceId,
				method: 'tools/call',
				query: '?tools=direct',
				bearerToken: callerTokenSentinel,
				id: 'approval-call',
				params: {
					...toolCall('linear__create_issue', { title: 'x' }),
					_meta: { progressToken: 'p-1' },
				},
			}),
		);
		const driver = lockstepClockDriver(clock);
		const firstHeartbeat = driver.driveUntil(startMs + 15_000);
		const response = await pending;
		await firstHeartbeat;
		expect(response.headers.get('content-type')).toContain('text/event-stream');
		const frames = sseFrameReader(response);
		const received: unknown[] = [];
		// Lockstep: the wait cannot pass heartbeat k + 1 until the clock moves, and the clock moves
		// only after heartbeat k was read, so every frame is delivered while the wait is open.
		const readHeartbeat = async (sequence: number): Promise<void> => {
			if (sequence > 24) return;
			await driver.driveUntil(startMs + sequence * 15_000);
			const frame = await frames.next();
			expect(clock.nowMs()).toBe(startMs + sequence * 15_000);
			expect(frame).toMatchObject({
				method: 'notifications/progress',
				params: { progressToken: 'p-1', progress: sequence },
			});
			received.push(frame);
			await readHeartbeat(sequence + 1);
		};
		await readHeartbeat(1);
		expect(vault.pollCalls).toHaveLength(14);
		vault.pollResponder = () => {
			pollTimestamps.push(clock.nowMs() - startMs);
			return {
				decision: 'completed',
				result: { content: [{ type: 'text', text: 'approved and created' }] },
			};
		};
		const lastHeartbeat = frames.next();
		driver.advanceCarried();
		expect(await lastHeartbeat).toMatchObject({
			method: 'notifications/progress',
			params: { progress: 25 },
		});
		received.push(await frames.next());
		expect(received.at(-1)).toMatchObject({
			id: 'approval-call',
			result: { content: [{ type: 'text', text: 'approved and created' }] },
		});
		expect(vault.pollCalls).toHaveLength(15);
		expect(pollTimestamps).toEqual([
			3_000, 9_000, 21_000, 45_000, 75_000, 105_000, 135_000, 165_000, 195_000, 225_000, 255_000,
			285_000, 315_000, 345_000, 375_000,
		]);
		for (const poll of vault.pollCalls) {
			expect(poll).toEqual({ workspaceId, operationId, pollCapability: capabilitySentinel });
		}
		expect(JSON.stringify(received)).not.toContain(capabilitySentinel);
		expect(JSON.stringify(received)).not.toContain(callerTokenSentinel);
	});

	it.each([
		{
			name: 'declined',
			decision: { decision: 'not_dispatched', reason: 'declined' } as const,
			code: approvalWaitErrorCodes.notDispatched,
		},
		{
			name: 'refused capability',
			decision: { decision: 'refused', reason: 'poll_capability_forged' } as const,
			code: approvalWaitErrorCodes.refused,
		},
	])(
		'ends a wait on the original stream when the decision is $name',
		async ({ decision, code }) => {
			const { ingress, vault, clock } = setup();
			vault.startResponder = () => ({
				kind: 'pending',
				operationId: '01900000-0000-7000-8000-000000000a02',
				pollCapability: capabilitySentinel,
				expiresAtMs: startMs + 900_000,
			});
			vault.pollResponder = () => decision;
			const pending = ingress.handle(
				modernMcpRequest({
					origin,
					workspaceId,
					method: 'tools/call',
					query: '?tools=direct',
					bearerToken: callerTokenSentinel,
					id: 'decided-call',
					params: toolCall('linear__create_issue', {}),
				}),
			);
			clock.advanceTo(await clock.nextSleep());
			const body = await jsonBody(await pending);
			expect(body).toMatchObject({ id: 'decided-call', error: { code } });
		},
	);

	it('ends with wait_expired at the capability expiry and stops polling', async () => {
		const { ingress, vault, clock } = setup();
		vault.startResponder = () => ({
			kind: 'pending',
			operationId: '01900000-0000-7000-8000-000000000a03',
			pollCapability: capabilitySentinel,
			expiresAtMs: startMs + 20_000,
		});
		const pending = ingress.handle(
			modernMcpRequest({
				origin,
				workspaceId,
				method: 'tools/call',
				query: '?tools=direct',
				bearerToken: callerTokenSentinel,
				id: 'expiring-call',
				params: toolCall('linear__create_issue', {}),
			}),
		);
		const driver = lockstepClockDriver(clock);
		const firstHeartbeat = driver.driveUntil(startMs + 15_000);
		const frames = sseFrameReader(await pending);
		await firstHeartbeat;
		const progress = await frames.next();
		expect(progress).toMatchObject({ method: 'notifications/progress' });
		const final = frames.next();
		// The deadline sleep at 20s is the last one; advancing past it ends the wait.
		await driver.driveUntil(startMs + 19_999);
		driver.advanceCarried();
		expect(await final).toMatchObject({
			id: 'expiring-call',
			error: { code: approvalWaitErrorCodes.waitExpired },
		});
		const pollsAtExpiry = vault.pollCalls.length;
		clock.advanceTo(startMs + 600_000);
		await Promise.resolve();
		expect(vault.pollCalls).toHaveLength(pollsAtExpiry);
	});

	it('stops polling when the caller disconnects mid-wait', async () => {
		const { ingress, vault, clock } = setup();
		vault.startResponder = () => ({
			kind: 'pending',
			operationId: '01900000-0000-7000-8000-000000000a04',
			pollCapability: capabilitySentinel,
			expiresAtMs: startMs + 900_000,
		});
		const disconnect = new AbortController();
		const pending = ingress.handle(
			modernMcpRequest({
				origin,
				workspaceId,
				method: 'tools/call',
				query: '?tools=direct',
				bearerToken: callerTokenSentinel,
				params: toolCall('linear__create_issue', {}),
				signal: disconnect.signal,
			}),
		);
		const driver = lockstepClockDriver(clock);
		const firstHeartbeat = driver.driveUntil(startMs + 15_000);
		const frames = sseFrameReader(await pending);
		await firstHeartbeat;
		await frames.next();
		await driver.driveUntil(startMs + 30_000);
		const pollsBeforeDisconnect = vault.pollCalls.length;
		disconnect.abort();
		await frames.cancel();
		clock.advanceTo(startMs + 600_000);
		await Promise.resolve();
		expect(vault.pollCalls).toHaveLength(pollsBeforeDisconnect);
	});
});
