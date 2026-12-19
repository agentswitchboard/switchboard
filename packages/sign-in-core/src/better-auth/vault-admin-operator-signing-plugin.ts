import {
	vaultAdminOperatorTokenClaimsSchema,
	vaultAdminOperatorTokenType,
} from '@agent-collaboration/tool-access/contracts';
import { createAuthEndpoint } from 'better-auth/api';
import { signJWT } from 'better-auth/plugins/jwt';

import { signInJwtOptions } from '#sign-in-core/better-auth/native-jwt-options';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';

type OperatorSigningEndpoint = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'POST'; body: typeof vaultAdminOperatorTokenClaimsSchema },
		{ readonly token: string }
	>
>;

export function createVaultAdminOperatorSigningPlugin(
	configuration: Pick<SignInConfiguration, 'issuer'>,
): {
	readonly id: 'vault-admin-operator-signing';
	readonly endpoints: { readonly signVaultAdminOperatorToken: OperatorSigningEndpoint };
} {
	const options = signInJwtOptions(configuration);
	return {
		id: 'vault-admin-operator-signing',
		endpoints: {
			signVaultAdminOperatorToken: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: vaultAdminOperatorTokenClaimsSchema },
				async (context) => ({
					token: await signJWT(context, {
						options,
						header: { typ: vaultAdminOperatorTokenType },
						payload: context.body,
					}),
				}),
			),
		},
	};
}
