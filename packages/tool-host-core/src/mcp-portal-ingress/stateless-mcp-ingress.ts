import { resolveToolLoading, toolLoadingMode } from '@agent-collaboration/tool-engine/mcp-gateway';
import {
	createMcpHandler,
	ProtocolError,
	Server,
	type CallToolResult,
	type ServerContext,
	type Tool,
} from '@modelcontextprotocol/server';
import { z } from 'zod';

import {
	callToolArgumentsSchema,
	describeToolArgumentsSchema,
	exposedTool,
	exposedToolNameSchema,
	portalCallToolName,
	portalDescribeToolName,
	portalJsonObjectSchema,
	portalMetaTools,
	portalSearchToolName,
	relayedToolResult,
	searchToolsArgumentsSchema,
	toolTextResult,
	type PortalToolMode,
} from '#tool-host-core/mcp-portal-ingress/portal-tool-surface';
import { searchToolCatalog } from '#tool-host-core/mcp-portal-ingress/tool-catalog-bm25-search';
import type {
	VaultCallerRefusal,
	VaultDispatchPort,
	VaultEvaluateAndStartResult,
} from '#tool-host-core/mcp-portal-ingress/vault-dispatch-port';
import {
	approvalWaitErrorCodes,
	type ApprovalWaitClock,
	type ApprovalWaitJsonObject,
} from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';
import { pollPendingOperation } from '#tool-host-core/mcp-portal-sse/poll-pending-operation';

/**
 * The stateless MCP `2026-07-28` Portal ingress (spec E1, R6; program design §1 and §5). One
 * HTTP request is one MCP exchange: the SDK's `createMcpHandler` with `legacy: 'reject'` refuses
 * every pre-2026-07-28 request (initialize handshakes, session reuse) before a server is built,
 * and each exchange forwards the caller's raw bearer token to the private Vault.
 *
 * A call that needs a human decision stays on its original response: the handler emits
 * `notifications/progress` heartbeats (the SDK upgrades the response to SSE on the first one)
 * while it polls the Vault with the sealed `poll_capability`, then answers the original request
 * id. The wait is driven by the injected clock and ends on decision, capability expiry or
 * client disconnect. Nothing here stores state between requests, and nothing echoes the caller
 * token, the capability or any upstream credential.
 */
export const portalIngressErrorCodes = {
	/** The Vault refused the caller (for example `unauthenticated`). */
	callerRefused: -32014,
	/** The caller abandoned the wait; no answer is delivered. */
	waitAborted: -32015,
	unknownTool: -32602,
} as const;

export const portalIngressIdentity = { name: 'switchboard-mcp-portal', version: '0.0.153' };

const defaultMaxRequestBodyBytes = 1024 * 1024;

export interface StatelessMcpIngressProps {
	readonly vault: VaultDispatchPort;
	readonly clock: ApprovalWaitClock;
	readonly maxRequestBodyBytes?: number;
	readonly heartbeatIntervalMs?: number;
	readonly pollIntervalMs?: number;
}

export interface StatelessMcpIngress {
	handle(request: Request): Promise<Response>;
}

const workspaceRoutePattern = /^\/workspaces\/([^/]+)\/mcp$/u;
const bearerPattern = /^Bearer[ ]+([^ ]+)$/iu;

interface PortalExchange {
	readonly workspaceId: string;
	readonly callerToken: string;
	readonly mode: PortalToolMode;
}

function callerRefusedError(refusal: VaultCallerRefusal): ProtocolError {
	return new ProtocolError(portalIngressErrorCodes.callerRefused, refusal.message, {
		code: refusal.code,
	});
}

function unknownToolError(): ProtocolError {
	return new ProtocolError(portalIngressErrorCodes.unknownTool, 'Unknown or denied tool.');
}

function parseExchange(request: Request): PortalExchange | Response {
	const url = new URL(request.url);
	const workspaceId = z.uuid().safeParse(workspaceRoutePattern.exec(url.pathname)?.[1]);
	if (!workspaceId.success) {
		return Response.json({ error: 'not-found' }, { status: 404 });
	}
	const callerToken = bearerPattern.exec(request.headers.get('authorization') ?? '')?.[1];
	if (callerToken === undefined) {
		return Response.json(
			{ error: 'unauthenticated' },
			{ status: 401, headers: { 'www-authenticate': 'Bearer' } },
		);
	}
	return {
		workspaceId: workspaceId.data.toLowerCase(),
		callerToken,
		mode: toolLoadingMode(resolveToolLoading(url)),
	};
}

export function createStatelessMcpIngress(props: StatelessMcpIngressProps): StatelessMcpIngress {
	async function listExposedTools(exchange: PortalExchange): Promise<readonly Tool[]> {
		const listed = await props.vault.listTools({
			workspaceId: exchange.workspaceId,
			callerToken: exchange.callerToken,
		});
		if (listed.kind === 'refused') {
			throw callerRefusedError(listed);
		}
		return listed.tools.flatMap((descriptor) => {
			const tool = exposedTool(descriptor);
			return tool === null ? [] : [tool];
		});
	}

	async function awaitApproval(
		exchange: PortalExchange,
		pending: Extract<VaultEvaluateAndStartResult, { kind: 'pending' }>,
		context: ServerContext,
		progressToken: string | number,
	): Promise<CallToolResult> {
		const events = pollPendingOperation({
			operationId: pending.operationId,
			pollCapability: pending.pollCapability,
			pollDecision: async (poll) =>
				await props.vault.pollDecision({
					workspaceId: exchange.workspaceId,
					operationId: poll.operationId,
					pollCapability: poll.pollCapability,
				}),
			clock: props.clock,
			signal: context.mcpReq.signal,
			waitDeadlineMs: pending.expiresAtMs,
			...(props.heartbeatIntervalMs === undefined
				? {}
				: { heartbeatIntervalMs: props.heartbeatIntervalMs }),
			...(props.pollIntervalMs === undefined ? {} : { pollIntervalMs: props.pollIntervalMs }),
		});
		const data = { operationId: pending.operationId };
		for await (const event of events) {
			switch (event.kind) {
				case 'heartbeat':
					await context.mcpReq.notify({
						method: 'notifications/progress',
						params: {
							progressToken,
							progress: event.sequence,
							message: `Waiting for approval (${Math.floor(event.elapsedMs / 1000)}s)`,
						},
					});
					break;
				case 'aborted':
					throw new ProtocolError(
						portalIngressErrorCodes.waitAborted,
						'Approval wait aborted',
						data,
					);
				case 'wait_expired':
					throw new ProtocolError(
						approvalWaitErrorCodes.waitExpired,
						'Approval wait expired',
						data,
					);
				case 'decided':
					switch (event.decision.decision) {
						case 'completed':
							return relayedToolResult(event.decision.result);
						case 'not_dispatched':
							throw new ProtocolError(
								approvalWaitErrorCodes.notDispatched,
								'Tool call was not dispatched',
								{ ...data, reason: event.decision.reason },
							);
						case 'ambiguous':
							throw new ProtocolError(
								approvalWaitErrorCodes.ambiguous,
								'Tool call outcome is ambiguous',
								{ ...data, reason: event.decision.reason },
							);
						case 'refused':
							throw new ProtocolError(approvalWaitErrorCodes.refused, 'Approval wait refused', {
								...data,
								reason: event.decision.reason,
							});
						default: {
							const unhandled: never = event.decision;
							throw new Error(`unhandled approval decision ${JSON.stringify(unhandled)}`);
						}
					}
				default: {
					const unhandled: never = event;
					throw new Error(`unhandled approval wait event ${JSON.stringify(unhandled)}`);
				}
			}
		}
		throw new ProtocolError(portalIngressErrorCodes.waitAborted, 'Approval wait aborted', data);
	}

	async function startToolCall(
		exchange: PortalExchange,
		toolName: string,
		toolArguments: ApprovalWaitJsonObject,
		context: ServerContext,
		progressToken: string | number,
	): Promise<CallToolResult> {
		const started = await props.vault.evaluateAndStart({
			workspaceId: exchange.workspaceId,
			callerToken: exchange.callerToken,
			toolName,
			arguments: toolArguments,
			operationKey: null,
		});
		switch (started.kind) {
			case 'completed':
				return relayedToolResult(started.result);
			case 'pending':
				return await awaitApproval(exchange, started, context, progressToken);
			case 'not_dispatched':
				throw new ProtocolError(
					approvalWaitErrorCodes.notDispatched,
					'Tool call was not dispatched',
					{ reason: started.reason },
				);
			case 'ambiguous':
				throw new ProtocolError(
					approvalWaitErrorCodes.ambiguous,
					'Tool call outcome is ambiguous',
					{ reason: started.reason },
				);
			case 'refused':
				throw callerRefusedError(started);
			default: {
				const unhandled: never = started;
				throw new Error(`unhandled start result ${JSON.stringify(unhandled)}`);
			}
		}
	}

	function createExchangeServer(exchange: PortalExchange): Server {
		const server = new Server(portalIngressIdentity, { capabilities: { tools: {} } });
		server.setRequestHandler('tools/list', async () => ({
			tools:
				exchange.mode === 'direct' ? [...(await listExposedTools(exchange))] : [...portalMetaTools],
		}));
		server.setRequestHandler('tools/call', async (request, context) => {
			const progressToken = request.params['_meta']?.progressToken ?? context.mcpReq.id;
			const input = request.params.arguments ?? {};
			if (exchange.mode === 'direct') {
				const toolArguments = portalJsonObjectSchema.safeParse(input);
				if (!exposedToolNameSchema.safeParse(request.params.name).success || !toolArguments.success)
					throw unknownToolError();
				return await startToolCall(
					exchange,
					request.params.name,
					toolArguments.data,
					context,
					progressToken,
				);
			}
			switch (request.params.name) {
				case portalSearchToolName: {
					const search = searchToolsArgumentsSchema.safeParse(input);
					if (!search.success) return toolTextResult('search_tools needs a query.', true);
					const tools = await listExposedTools(exchange);
					const hits = searchToolCatalog(
						tools.map((tool) => ({
							name: tool.name,
							description: tool.description ?? '',
							inputSchema: {},
						})),
						search.data.query,
						search.data.limit,
					);
					return {
						content: [
							{
								type: 'text',
								text: JSON.stringify({
									tools: hits.map((hit) => ({
										name: hit.tool.name,
										description: hit.tool.description,
									})),
								}),
							},
						],
					};
				}
				case portalDescribeToolName: {
					const describe = describeToolArgumentsSchema.safeParse(input);
					if (!describe.success) return toolTextResult('describe_tool needs a tool name.', true);
					const tool = (await listExposedTools(exchange)).find(
						(candidate) => candidate.name === describe.data.name,
					);
					if (tool === undefined) throw unknownToolError();
					return { content: [{ type: 'text', text: JSON.stringify(tool) }] };
				}
				case portalCallToolName: {
					const call = callToolArgumentsSchema.safeParse(input);
					if (!call.success) return toolTextResult('call_tool needs a tool name.', true);
					return await startToolCall(
						exchange,
						call.data.name,
						call.data.arguments,
						context,
						progressToken,
					);
				}
				default:
					throw unknownToolError();
			}
		});
		return server;
	}

	return {
		async handle(request: Request): Promise<Response> {
			const exchange = parseExchange(request);
			if (exchange instanceof Response) {
				return exchange;
			}
			const handler = createMcpHandler(async () => createExchangeServer(exchange), {
				legacy: 'reject',
				// Heartbeats come from the injected-clock approval wait, never a real-time timer.
				keepAliveMs: 0,
				maxRequestBodySize: props.maxRequestBodyBytes ?? defaultMaxRequestBodyBytes,
			});
			return await handler.fetch(request);
		},
	};
}
