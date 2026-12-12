import {
	createMcpPortalWorkerIngress,
	type McpPortalWorkerBindings,
} from '#worker-host/mcp-portal-worker/mcp-portal-worker-composition';

/**
 * Main module of the stateless MCP Portal Worker (`wrangler.mcp-portal.example.jsonc`). Each
 * request is one MCP exchange; nothing is kept between requests.
 */
export default {
	async fetch(request: Request, bindings: McpPortalWorkerBindings): Promise<Response> {
		return await createMcpPortalWorkerIngress(bindings).handle(request);
	},
};
