export const centralEntryHeaderName = 'x-central-entry';
export const centralEntryHeaderValue = 'private-mcp-portal';

/** One request to Central over the private binding or socket. */
export type CentralPortalFetch = (request: Request) => Promise<Response>;

export class CentralPortalRpcError extends Error {
	override readonly name = 'CentralPortalRpcError';
}
