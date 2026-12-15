import {
	createAuthBffService,
	type AuthBffService,
} from '@agent-collaboration/sign-in-core/better-auth';
import { WorkerEntrypoint } from 'cloudflare:workers';

import { signInWorkerConfiguration } from '#sign-in-host-cloudflare/worker-configuration';

/** Named Service Binding only; no public fetch endpoint admits these operations. */
export class AuthBff extends WorkerEntrypoint<AuthWorkerEnv> {
	verifySession(
		input: Parameters<AuthBffService['verifySession']>[0],
	): ReturnType<AuthBffService['verifySession']> {
		return createAuthBffService(signInWorkerConfiguration(this.env), {
			deferAfterResponse: (work: Promise<unknown>): void => this.ctx.waitUntil(work),
		}).verifySession(input);
	}
	readSignedInRouteContext(
		input: Parameters<AuthBffService['readSignedInRouteContext']>[0],
	): ReturnType<AuthBffService['readSignedInRouteContext']> {
		return createAuthBffService(signInWorkerConfiguration(this.env), {
			deferAfterResponse: (work: Promise<unknown>): void => this.ctx.waitUntil(work),
		}).readSignedInRouteContext(input);
	}
	mintPersonLinkWebToken(
		input: Parameters<AuthBffService['mintPersonLinkWebToken']>[0],
	): ReturnType<AuthBffService['mintPersonLinkWebToken']> {
		return createAuthBffService(signInWorkerConfiguration(this.env), {
			deferAfterResponse: (work: Promise<unknown>): void => this.ctx.waitUntil(work),
		}).mintPersonLinkWebToken(input);
	}
	executeOrganizationAction(
		input: Parameters<AuthBffService['executeOrganizationAction']>[0],
	): ReturnType<AuthBffService['executeOrganizationAction']> {
		return createAuthBffService(signInWorkerConfiguration(this.env), {
			deferAfterResponse: (work: Promise<unknown>): void => this.ctx.waitUntil(work),
		}).executeOrganizationAction(input);
	}
	revokeSession(
		input: Parameters<AuthBffService['revokeSession']>[0],
	): ReturnType<AuthBffService['revokeSession']> {
		return createAuthBffService(signInWorkerConfiguration(this.env), {
			deferAfterResponse: (work: Promise<unknown>): void => this.ctx.waitUntil(work),
		}).revokeSession(input);
	}
}
