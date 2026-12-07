import { passkeyClient } from '@better-auth/passkey/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

export const browserAuthClient = createAuthClient({
	plugins: [twoFactorClient(), passkeyClient()],
});
