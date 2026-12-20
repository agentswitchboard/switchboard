import {
	mcpPortalCallerTokenClaimsSchema,
	mcpConnectGrantTokenClaimsSchema,
} from '@agent-collaboration/tool-access/contracts';
import { createAuthEndpoint } from 'better-auth/api';

import { signProfileToken } from '#sign-in-core/better-auth/switchboard-jwt-plugin';
import type { SwitchboardTokenSigner } from '#sign-in-core/signing-keys/switchboard-token-signer';

type McpSigningEndpoint<
	Schema extends typeof mcpPortalCallerTokenClaimsSchema | typeof mcpConnectGrantTokenClaimsSchema,
> = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'POST'; body: Schema },
		{ readonly token: string }
	>
>;

export function createMcpPortalSigningPlugin(tokenSigner: SwitchboardTokenSigner): {
	readonly id: 'mcp-portal-signing';
	readonly endpoints: {
		readonly signMcpPortalCallerToken: McpSigningEndpoint<typeof mcpPortalCallerTokenClaimsSchema>;
		readonly signMcpConnectGrantToken: McpSigningEndpoint<typeof mcpConnectGrantTokenClaimsSchema>;
	};
} {
	return {
		id: 'mcp-portal-signing',
		endpoints: {
			signMcpPortalCallerToken: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: mcpPortalCallerTokenClaimsSchema },
				async (context) => ({
					token: await signProfileToken(tokenSigner, context.body.token_profile, context.body),
				}),
			),
			signMcpConnectGrantToken: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: mcpConnectGrantTokenClaimsSchema },
				async (context) => ({
					token: await signProfileToken(tokenSigner, context.body.token_profile, context.body),
				}),
			),
		},
	};
}
