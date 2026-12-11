import { CallToolResultSchema } from '@modelcontextprotocol/core';
import type { CallToolResult, Tool } from '@modelcontextprotocol/server';
import { z } from 'zod';

import { maxToolSearchResults } from '#tool-host-core/mcp-portal-ingress/tool-catalog-bm25-search';
import type { PortalToolDescriptor } from '#tool-host-core/mcp-portal-ingress/vault-dispatch-port';
import type { ApprovalWaitJsonObject } from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';

/**
 * What a caller sees for each `?tools=` mode (spec E1):
 *
 * - `direct`: every allowed upstream tool as `<attachment_alias>__<tool_name>`.
 * - `indirect`: three bounded meta-tools (`search_tools`, `describe_tool`, `call_tool`) over the
 *   same catalog, so a large catalog never lands in the caller's context at once.
 */
export type PortalToolMode = 'direct' | 'indirect';

export const portalSearchToolName = 'search_tools';
export const portalDescribeToolName = 'describe_tool';
export const portalCallToolName = 'call_tool';

/** Central's `MCP_TOOL_NAME_MAX_BYTES`. */
export const mcpToolNameMaxBytes = 128;

const utf8Encoder = new TextEncoder();
/** Unicode general category `Cc`, what Rust's `char::is_control` tests. */
const controlCharacterPattern = /\p{Cc}/u;

/**
 * Central's `McpToolName` (`codex-router` `workspace-model::mcp_values::is_tool_name`): one exact
 * upstream tool name, 1 to 128 UTF-8 bytes, with no control character. Any other character,
 * such as `/` or a space, is a valid tool name.
 */
export function isMcpToolName(name: string): boolean {
	return (
		name.length > 0 &&
		utf8Encoder.encode(name).length <= mcpToolNameMaxBytes &&
		!controlCharacterPattern.test(name)
	);
}

/** The attachment alias before `__`; it never contains `__` and never ends with `_`. */
const attachmentAliasPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]|_(?!_)){0,63}$/u;
const exposedToolSeparator = '__';

/** `<alias>__<tool>`: the alias never contains `__`, so the first `__` splits the name. */
function isExposedToolName(name: string): boolean {
	const separatorIndex = name.indexOf(exposedToolSeparator);
	if (separatorIndex < 1) return false;
	return (
		attachmentAliasPattern.test(name.slice(0, separatorIndex)) &&
		isMcpToolName(name.slice(separatorIndex + exposedToolSeparator.length))
	);
}

export const exposedToolNameSchema = z.string().refine(isExposedToolName, {
	message: 'expected <alias>__<tool> with a Central-valid tool name',
});

const jsonValueSchema: z.ZodType<ApprovalWaitJsonObject[string]> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.array(jsonValueSchema),
		z.record(z.string(), jsonValueSchema),
	]),
);
export const portalJsonObjectSchema: z.ZodType<ApprovalWaitJsonObject> = z.record(
	z.string(),
	jsonValueSchema,
);

export const searchToolsArgumentsSchema = z
	.object({
		query: z.string().min(1).max(512),
		limit: z.number().int().min(1).max(maxToolSearchResults).default(5),
	})
	.strict();

export const describeToolArgumentsSchema = z.object({ name: exposedToolNameSchema }).strict();

export const callToolArgumentsSchema = z
	.object({
		name: exposedToolNameSchema,
		arguments: portalJsonObjectSchema.default({}),
	})
	.strict();

export const portalMetaTools: readonly Tool[] = [
	{
		name: portalSearchToolName,
		description:
			'Search this workspace’s connected tools by keyword. Returns the best matches by name and description.',
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'Words describing the tool you need.' },
				limit: { type: 'integer', minimum: 1, maximum: maxToolSearchResults },
			},
			required: ['query'],
			additionalProperties: false,
		},
	},
	{
		name: portalDescribeToolName,
		description: 'Describe one tool found by search_tools, including its input schema.',
		inputSchema: {
			type: 'object',
			properties: { name: { type: 'string', description: 'The <alias>__<tool> name.' } },
			required: ['name'],
			additionalProperties: false,
		},
	},
	{
		name: portalCallToolName,
		description: 'Call one tool found by search_tools with its arguments.',
		inputSchema: {
			type: 'object',
			properties: {
				name: { type: 'string', description: 'The <alias>__<tool> name.' },
				arguments: { type: 'object', description: 'Arguments matching the tool input schema.' },
			},
			required: ['name'],
			additionalProperties: false,
		},
	},
];

const toolInputSchemaSchema = z.looseObject({ type: z.literal('object') });

/** A Vault descriptor as an MCP tool; a descriptor without an object input schema is dropped. */
export function exposedTool(descriptor: PortalToolDescriptor): Tool | null {
	const inputSchema = toolInputSchemaSchema.safeParse(descriptor.inputSchema);
	if (!exposedToolNameSchema.safeParse(descriptor.name).success || !inputSchema.success) {
		return null;
	}
	return {
		name: descriptor.name,
		description: descriptor.description,
		inputSchema: inputSchema.data,
	};
}

export function toolTextResult(text: string, isError: boolean): CallToolResult {
	return { content: [{ type: 'text', text }], isError };
}

export const unrelayableToolResultMessage = 'The tool returned a result the Portal cannot relay.';

/**
 * The upstream result as the caller receives it, validated by the pinned SDK's own
 * `CallToolResultSchema`. The Portal keeps no narrower vocabulary of its own, so every content block
 * the protocol defines (`text`, `image`, `audio`, `resource_link`, embedded `resource`), with its
 * `annotations` and `_meta`, any `structuredContent` value, `isError` and the result `_meta` reach the
 * caller as the upstream sent them. A payload that is not a `CallToolResult` becomes an error result.
 */
export function relayedToolResult(result: ApprovalWaitJsonObject): CallToolResult {
	const parsed = CallToolResultSchema.safeParse(result);
	return parsed.success ? parsed.data : toolTextResult(unrelayableToolResultMessage, true);
}
