import { createAuthEndpoint } from 'better-auth/api';

import { signProfileToken } from '#sign-in-core/better-auth/switchboard-jwt-plugin';
import { personLinkTokenClaimsSchema } from '#sign-in-core/contracts/person-link-token';
import type { SwitchboardTokenSigner } from '#sign-in-core/signing-keys/switchboard-token-signer';

type PersonLinkSigningEndpoint = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'POST'; body: typeof personLinkTokenClaimsSchema },
		{ readonly token: string }
	>
>;

export function createPersonLinkSigningPlugin(tokenSigner: SwitchboardTokenSigner): {
	readonly id: 'person-link-signing';
	readonly endpoints: { readonly signPersonLinkToken: PersonLinkSigningEndpoint };
} {
	return {
		id: 'person-link-signing',
		endpoints: {
			signPersonLinkToken: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: personLinkTokenClaimsSchema },
				async (context) => ({
					token: await signProfileToken(tokenSigner, context.body.token_profile, context.body),
				}),
			),
		},
	};
}
