import {
	createAuthBffService,
	type AuthBffService,
	type SignInHttpHandlerOptions,
} from '@agent-collaboration/sign-in-core/better-auth';
import { WorkerEntrypoint } from 'cloudflare:workers';

import { ensurePersonCliLoginsAdopted } from '#sign-in-host-cloudflare/refresh-chains/worker-person-cli-login-backfill';
import { signInWorkerConfiguration } from '#sign-in-host-cloudflare/worker-configuration';
import { markSignInIsolateWarmed } from '#sign-in-host-cloudflare/worker-request-observability';
import { workerSignInTracer } from '#sign-in-host-cloudflare/worker-tracer';

function workerBff(
	env: AuthWorkerEnv,
	context: Pick<ExecutionContext, 'waitUntil'>,
): AuthBffService {
	markSignInIsolateWarmed();
	const options = {
		deferAfterResponse: (work: Promise<unknown>): void => context.waitUntil(work),
		tracer: workerSignInTracer,
	} satisfies SignInHttpHandlerOptions;
	return createAuthBffService(signInWorkerConfiguration(env), options);
}

/** Named Service Binding only; no public fetch endpoint admits these operations. */
export class AuthBff extends WorkerEntrypoint<AuthWorkerEnv> {
	verifySession(
		input: Parameters<AuthBffService['verifySession']>[0],
	): ReturnType<AuthBffService['verifySession']> {
		return workerSignInTracer.withSpan(
			'sign-in.auth-bff.verifySession',
			{ 'url.route': '/auth-bff/verifySession' },
			() => workerBff(this.env, this.ctx).verifySession(input),
		);
	}
	readSignedInRouteContext(
		input: Parameters<AuthBffService['readSignedInRouteContext']>[0],
	): ReturnType<AuthBffService['readSignedInRouteContext']> {
		return workerSignInTracer.withSpan(
			'sign-in.auth-bff.readSignedInRouteContext',
			{ 'url.route': '/auth-bff/readSignedInRouteContext' },
			() => workerBff(this.env, this.ctx).readSignedInRouteContext(input),
		);
	}
	mintPersonLinkWebToken(
		input: Parameters<AuthBffService['mintPersonLinkWebToken']>[0],
	): ReturnType<AuthBffService['mintPersonLinkWebToken']> {
		return workerSignInTracer.withSpan(
			'sign-in.auth-bff.mintPersonLinkWebToken',
			{ 'url.route': '/auth-bff/mintPersonLinkWebToken' },
			() => workerBff(this.env, this.ctx).mintPersonLinkWebToken(input),
		);
	}
	executeOrganizationAction(
		input: Parameters<AuthBffService['executeOrganizationAction']>[0],
	): ReturnType<AuthBffService['executeOrganizationAction']> {
		return workerSignInTracer.withSpan(
			'sign-in.auth-bff.executeOrganizationAction',
			{ 'url.route': '/auth-bff/executeOrganizationAction' },
			async () => {
				if ((await ensurePersonCliLoginsAdopted(this.env)) !== 'ready')
					return { ok: false, refusal: { kind: 'unavailable' } };
				return workerBff(this.env, this.ctx).executeOrganizationAction(input);
			},
		);
	}
	revokeSession(
		input: Parameters<AuthBffService['revokeSession']>[0],
	): ReturnType<AuthBffService['revokeSession']> {
		return workerSignInTracer.withSpan(
			'sign-in.auth-bff.revokeSession',
			{ 'url.route': '/auth-bff/revokeSession' },
			async () => {
				// This ends browser sessions, which older command-line logins may still depend on.
				if ((await ensurePersonCliLoginsAdopted(this.env)) !== 'ready')
					return { ok: false, refusal: { kind: 'unavailable' } };
				return workerBff(this.env, this.ctx).revokeSession(input);
			},
		);
	}
}
