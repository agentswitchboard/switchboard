import {
	createSignInSigningKeyAdmin,
	type SignInSigningKeyAdmin,
} from '@agent-collaboration/sign-in-core/better-auth';
import { WorkerEntrypoint } from 'cloudflare:workers';

import { signInWorkerConfiguration } from '#sign-in-host-cloudflare/worker-configuration';
export class SignInSigningKeyRecovery
	extends WorkerEntrypoint<AuthWorkerEnv>
	implements SignInSigningKeyAdmin
{
	async status(
		...args: Parameters<SignInSigningKeyAdmin['status']>
	): ReturnType<SignInSigningKeyAdmin['status']> {
		return createSignInSigningKeyAdmin(signInWorkerConfiguration(this.env)).status(...args);
	}
	async initializeEmptyStore(
		...args: Parameters<SignInSigningKeyAdmin['initializeEmptyStore']>
	): ReturnType<SignInSigningKeyAdmin['initializeEmptyStore']> {
		return createSignInSigningKeyAdmin(signInWorkerConfiguration(this.env)).initializeEmptyStore(
			...args,
		);
	}
	async stage(
		...args: Parameters<SignInSigningKeyAdmin['stage']>
	): ReturnType<SignInSigningKeyAdmin['stage']> {
		return createSignInSigningKeyAdmin(signInWorkerConfiguration(this.env)).stage(...args);
	}
	async activate(
		...args: Parameters<SignInSigningKeyAdmin['activate']>
	): ReturnType<SignInSigningKeyAdmin['activate']> {
		return createSignInSigningKeyAdmin(signInWorkerConfiguration(this.env)).activate(...args);
	}
	async retire(
		...args: Parameters<SignInSigningKeyAdmin['retire']>
	): ReturnType<SignInSigningKeyAdmin['retire']> {
		return createSignInSigningKeyAdmin(signInWorkerConfiguration(this.env)).retire(...args);
	}
	async revoke(
		...args: Parameters<SignInSigningKeyAdmin['revoke']>
	): ReturnType<SignInSigningKeyAdmin['revoke']> {
		return createSignInSigningKeyAdmin(signInWorkerConfiguration(this.env)).revoke(...args);
	}
	async rewrap(
		...args: Parameters<SignInSigningKeyAdmin['rewrap']>
	): ReturnType<SignInSigningKeyAdmin['rewrap']> {
		return createSignInSigningKeyAdmin(signInWorkerConfiguration(this.env)).rewrap(...args);
	}
	async fenceOldDatabase(
		...args: Parameters<SignInSigningKeyAdmin['fenceOldDatabase']>
	): ReturnType<SignInSigningKeyAdmin['fenceOldDatabase']> {
		return createSignInSigningKeyAdmin(signInWorkerConfiguration(this.env)).fenceOldDatabase(
			...args,
		);
	}
	async beginRecovery(
		...args: Parameters<SignInSigningKeyAdmin['beginRecovery']>
	): ReturnType<SignInSigningKeyAdmin['beginRecovery']> {
		return createSignInSigningKeyAdmin(signInWorkerConfiguration(this.env)).beginRecovery(...args);
	}
	async completeRecovery(
		...args: Parameters<SignInSigningKeyAdmin['completeRecovery']>
	): ReturnType<SignInSigningKeyAdmin['completeRecovery']> {
		return createSignInSigningKeyAdmin(signInWorkerConfiguration(this.env)).completeRecovery(
			...args,
		);
	}
	async reSignOrganizationsForKeyChange(
		...args: Parameters<SignInSigningKeyAdmin['reSignOrganizationsForKeyChange']>
	): ReturnType<SignInSigningKeyAdmin['reSignOrganizationsForKeyChange']> {
		return createSignInSigningKeyAdmin(
			signInWorkerConfiguration(this.env),
		).reSignOrganizationsForKeyChange(...args);
	}
}
