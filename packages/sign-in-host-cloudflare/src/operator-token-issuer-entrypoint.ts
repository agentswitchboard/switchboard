import {
	createVaultAdminOperatorTokenIssuer,
	type VaultAdminOperatorTokenIssuer,
} from '@agent-collaboration/sign-in-core/better-auth';
import { WorkerEntrypoint } from 'cloudflare:workers';

import { signInWorkerConfiguration } from '#sign-in-host-cloudflare/worker-configuration';

/** Only the named service binding exposes issuance. */
export class OperatorTokenIssuer extends WorkerEntrypoint<AuthWorkerEnv> {
	mintVaultAdminOperatorToken(
		input: Parameters<VaultAdminOperatorTokenIssuer['mintVaultAdminOperatorToken']>[0],
	): ReturnType<VaultAdminOperatorTokenIssuer['mintVaultAdminOperatorToken']> {
		return createVaultAdminOperatorTokenIssuer(
			signInWorkerConfiguration(this.env),
		).mintVaultAdminOperatorToken(input);
	}
}
