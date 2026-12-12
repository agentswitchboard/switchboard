import {
	mcpPortalCallerTokenClaimsSchema,
	mcpConnectGrantTokenClaimsSchema,
	mcpPortalTokenType,
} from '@agent-collaboration/tool-access/contracts';
import { createAuthEndpoint } from 'better-auth/api';
import { signJWT } from 'better-auth/plugins/jwt';

import { signInJwtOptions } from '#sign-in-core/better-auth/native-jwt-options';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';

type McpSigningEndpoint<
	Schema extends typeof mcpPortalCallerTokenClaimsSchema | typeof mcpConnectGrantTokenClaimsSchema,
> = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'POST'; body: Schema },
		{ readonly token: string }
	>
>;

export function createMcpPortalSigningPlugin(configuration: Pick<SignInConfiguration, 'issuer'>): {
	readonly id: 'mcp-portal-signing';
	readonly endpoints: {
		readonly signMcpPortalCallerToken: McpSigningEndpoint<typeof mcpPortalCallerTokenClaimsSchema>;
		readonly signMcpConnectGrantToken: McpSigningEndpoint<typeof mcpConnectGrantTokenClaimsSchema>;
	};
} {
	const options = signInJwtOptions(configuration);
	const header = { typ: mcpPortalTokenType };
	return {
		id: 'mcp-portal-signing',
		endpoints: {
			signMcpPortalCallerToken: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: mcpPortalCallerTokenClaimsSchema },
				async (context) => ({
					token: await signJWT(context, { options, header, payload: context.body }),
				}),
			),
			signMcpConnectGrantToken: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: mcpConnectGrantTokenClaimsSchema },
				async (context) => ({
					token: await signJWT(context, { options, header, payload: context.body }),
				}),
			),
		},
	};
}
