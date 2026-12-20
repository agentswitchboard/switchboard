import { vaultAdminOperatorTokenClaimsSchema } from '@agent-collaboration/tool-access/contracts';
import { createAuthEndpoint } from 'better-auth/api';

import { signProfileToken } from '#sign-in-core/better-auth/switchboard-jwt-plugin';
import type { SwitchboardTokenSigner } from '#sign-in-core/signing-keys/switchboard-token-signer';

type OperatorSigningEndpoint = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'POST'; body: typeof vaultAdminOperatorTokenClaimsSchema },
		{ readonly token: string }
	>
>;

export function createVaultAdminOperatorSigningPlugin(tokenSigner: SwitchboardTokenSigner): {
	readonly id: 'vault-admin-operator-signing';
	readonly endpoints: { readonly signVaultAdminOperatorToken: OperatorSigningEndpoint };
} {
	return {
		id: 'vault-admin-operator-signing',
		endpoints: {
			signVaultAdminOperatorToken: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: vaultAdminOperatorTokenClaimsSchema },
				async (context) => ({
					token: await signProfileToken(tokenSigner, context.body.token_profile, context.body),
				}),
			),
		},
	};
}
