/// <reference types="../worker-configuration.gen.d.ts" preserve="true" />

import {
	createOrganizationPolicyDigestOperations,
	type OrganizationPolicyDigestAdvancement,
	type OrganizationPolicyDigestCompleteness,
	createOrganizationRosterOperations,
	type OrganizationRosterBackfill,
	type OrganizationRosterCompleteness,
	runAuthorizationRevisionBackfill,
	runPersonCliLoginBackfill,
} from '@agent-collaboration/sign-in-core';
import {
	serveCachedPageAsset,
	createProviderRequestState,
	createSignInProvider,
	createSignInHttpHandler,
	createSignInManagementBinding,
	readSignInJwksResponse,
	signInStartupUnavailableResponse,
	type ComposerProxyTarget,
	type StartupTokenClients,
	type VaultOAuthCallbackClient,
} from '@agent-collaboration/sign-in-core/better-auth';
import { WorkerEntrypoint } from 'cloudflare:workers';

import { ensurePersonCliLoginsAdopted } from '#sign-in-host-cloudflare/refresh-chains/worker-person-cli-login-backfill';
import { workerClientAddressHeaders } from '#sign-in-host-cloudflare/worker-client-address';
import { resolveWorkerComposeRateLimit } from '#sign-in-host-cloudflare/worker-compose-rate-limit';
import { signInWorkerConfiguration } from '#sign-in-host-cloudflare/worker-configuration';
import { createWorkerRequestObserver } from '#sign-in-host-cloudflare/worker-request-observability';
import { workerSignInTracer } from '#sign-in-host-cloudflare/worker-tracer';

export { resolveWorkerComposeRateLimit };
export * from '#sign-in-host-cloudflare/pq-crypto-adapter';
export { OperatorTokenIssuer } from '#sign-in-host-cloudflare/operator-token-issuer-entrypoint';
export { AuthBff } from '#sign-in-host-cloudflare/auth-bff-entrypoint';

function workerRosterOperations(
	env: AuthWorkerEnv,
): ReturnType<typeof createOrganizationRosterOperations> {
	const configuration = signInWorkerConfiguration(env);
	return createOrganizationRosterOperations({
		...configuration,
		transport: { fetch: (request) => env.CENTRAL.fetch(request) },
		native: (deadlines) =>
			createSignInProvider({
				...configuration,
				platform: { ...configuration.platform, deadlines },
				authority: { kind: 'public' },
				requestState: createProviderRequestState(),
			}).api,
	});
}

function workerPolicyDigestOperations(
	env: AuthWorkerEnv,
): ReturnType<typeof createOrganizationPolicyDigestOperations> {
	const configuration = signInWorkerConfiguration(env);
	return createOrganizationPolicyDigestOperations({
		...configuration,
		native: () =>
			createSignInProvider({
				...configuration,
				authority: { kind: 'public' },
				requestState: createProviderRequestState(),
			}).api,
	});
}

/** Only the named service binding can reach agent management; the public fetch handler exposes no RPC route. */
export class AgentClientManagement extends WorkerEntrypoint<AuthWorkerEnv> {
	async advanceOrganizationPolicyDigest(): Promise<OrganizationPolicyDigestAdvancement> {
		return workerPolicyDigestOperations(this.env).advanceOrganizationPolicyDigest();
	}

	async verifyOrganizationPolicyDigestCompleteness(): Promise<OrganizationPolicyDigestCompleteness> {
		return workerPolicyDigestOperations(this.env).verifyOrganizationPolicyDigestCompleteness();
	}

	async backfillOrganizationRoster(): Promise<OrganizationRosterBackfill> {
		return workerRosterOperations(this.env).backfillOrganizationRoster();
	}

	async verifyOrganizationRosterCompleteness(): Promise<OrganizationRosterCompleteness> {
		return workerRosterOperations(this.env).verifyOrganizationRosterCompleteness();
	}

	/** Option D's deploy step: run once right after each deploy. There is no cron (owner, 12 Nov);
	 * a fenced write that meets a missing fence backfills its own organizations and retries once. */
	async backfillAuthorizationRevisions(): ReturnType<typeof runAuthorizationRevisionBackfill> {
		const configuration = signInWorkerConfiguration(this.env);
		return runAuthorizationRevisionBackfill({
			openDatabase: configuration.openDatabase,
			platform: configuration.platform,
		});
	}

	/** The same one-time adoption each isolate requires before serving; a deploy may run it first. */
	async backfillPersonCliLogins(): ReturnType<typeof runPersonCliLoginBackfill> {
		const configuration = signInWorkerConfiguration(this.env);
		return runPersonCliLoginBackfill({
			openDatabase: configuration.openDatabase,
			platform: configuration.platform,
		});
	}

	async humanCheckStatus(): ReturnType<
		ReturnType<typeof createSignInManagementBinding>['humanCheckStatus']
	> {
		return createSignInManagementBinding(signInWorkerConfiguration(this.env)).humanCheckStatus();
	}
	async isLiveOwner(props: {
		readonly token: string;
		readonly organizationId: string;
	}): Promise<boolean> {
		return createSignInManagementBinding(signInWorkerConfiguration(this.env)).isLiveOwner(props);
	}

	async ownsAgentClient(props: {
		readonly token: string;
		readonly organizationId: string;
		readonly clientId: string;
	}): Promise<boolean> {
		return createSignInManagementBinding(signInWorkerConfiguration(this.env)).ownsAgentClient(
			props,
		);
	}

	async registerAndLink(
		props: Parameters<ReturnType<typeof createSignInManagementBinding>['registerAndLink']>[0],
	): ReturnType<ReturnType<typeof createSignInManagementBinding>['registerAndLink']> {
		return createSignInManagementBinding(signInWorkerConfiguration(this.env)).registerAndLink(
			props,
		);
	}
	async link(
		props: Parameters<ReturnType<typeof createSignInManagementBinding>['link']>[0],
	): ReturnType<ReturnType<typeof createSignInManagementBinding>['link']> {
		return createSignInManagementBinding(signInWorkerConfiguration(this.env)).link(props);
	}
	async unlink(
		props: Parameters<ReturnType<typeof createSignInManagementBinding>['unlink']>[0],
	): ReturnType<ReturnType<typeof createSignInManagementBinding>['unlink']> {
		return createSignInManagementBinding(signInWorkerConfiguration(this.env)).unlink(props);
	}
	async disable(
		props: Parameters<ReturnType<typeof createSignInManagementBinding>['disable']>[0],
	): ReturnType<ReturnType<typeof createSignInManagementBinding>['disable']> {
		return createSignInManagementBinding(signInWorkerConfiguration(this.env)).disable(props);
	}
}

export class SignInJwks extends WorkerEntrypoint<AuthWorkerEnv> {
	override async fetch(request: Request): Promise<Response> {
		if (new URL(request.url).pathname !== '/api/auth/jwks')
			return new Response(null, { status: 404 });
		if (request.method !== 'GET')
			return new Response(null, { status: 405, headers: { allow: 'GET' } });
		return readSignInJwksResponse(signInWorkerConfiguration(this.env));
	}
}

function isComposerProxyBinding(
	value: unknown,
): value is { readonly fetch: (request: Request) => Promise<Response> } {
	return (
		typeof value === 'object' &&
		value !== null &&
		'fetch' in value &&
		typeof value.fetch === 'function'
	);
}

function optionalComposerProxyTarget(bindings: AuthWorkerEnv): ComposerProxyTarget | undefined {
	const candidate: unknown = Reflect.get(bindings, 'COMPOSER_PROXY');
	if (!isComposerProxyBinding(candidate)) return undefined;
	return {
		kind: 'service-binding',
		service: {
			fetch: (request: Request): Promise<Response> => candidate.fetch(request),
		},
	};
}

function isVaultOAuthCallbackClient(candidate: unknown): candidate is VaultOAuthCallbackClient {
	return (
		typeof candidate === 'object' &&
		candidate !== null &&
		typeof Reflect.get(candidate, 'completeCallback') === 'function'
	);
}

function optionalVaultOAuthCallbackClient(
	bindings: AuthWorkerEnv,
): VaultOAuthCallbackClient | undefined {
	const candidate: unknown = Reflect.get(bindings, 'VAULT_OAUTH');
	if (!isVaultOAuthCallbackClient(candidate)) return undefined;
	return { completeCallback: (request) => candidate.completeCallback(request) };
}

const observeRequest = createWorkerRequestObserver();
export default {
	async fetch(
		request: Request,
		bindings: AuthWorkerEnv,
		context: Pick<ExecutionContext, 'waitUntil'>,
	): Promise<Response> {
		const asset = await serveCachedPageAsset(
			request,
			typeof caches !== 'undefined' && 'default' in caches ? caches.default : undefined,
			(work) => context.waitUntil(work),
		);
		if (asset !== null) return asset;
		const observation = observeRequest(request);
		let response: Response;
		let tokenClients: StartupTokenClients = {};
		try {
			const configuration = signInWorkerConfiguration(bindings);
			const { ownerFleetCliClientId, machineLogin } = configuration.configuration;
			tokenClients = { ownerFleetCliClientId, machineRouterClientId: machineLogin?.routerClientId };
			if ((await ensurePersonCliLoginsAdopted(bindings)) !== 'ready')
				return observation.finish(
					await signInStartupUnavailableResponse({ ...tokenClients, request }),
				);
			const composerProxy = optionalComposerProxyTarget(bindings);
			const checkComposeRateLimit = resolveWorkerComposeRateLimit(bindings);
			// Sign-in serves no WebSocket: people and machines dial central's own routes directly.
			const handler = await workerSignInTracer.withSpan(
				'sign-in.worker.setup',
				{
					'http.request.method': request.method,
					'url.route': observation.route,
				},
				async () =>
					createSignInHttpHandler(configuration, {
						// A committed fence change drains after the response; a lost hint drains on the next Fleet call.
						deferAfterResponse: (work: Promise<unknown>): void => context.waitUntil(work),
						vaultOAuthCallback: optionalVaultOAuthCallbackClient(bindings),
						composerProxy,
						checkComposeRateLimit,
						tracer: workerSignInTracer,
					}),
			);
			observation.handlerReady();
			response = await handler(
				new Request(request, { headers: workerClientAddressHeaders(request.headers) }),
			);
		} catch {
			response = await signInStartupUnavailableResponse({ ...tokenClients, request });
		}
		return observation.finish(response);
	},
};
