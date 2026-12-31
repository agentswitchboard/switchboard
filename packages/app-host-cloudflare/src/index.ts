import { personIdSchema, uuid7Schema } from '@agent-collaboration/sign-in-core';
import type { AuthBffRefusal } from '@agent-collaboration/sign-in-core/better-auth';
import {
	serveCachedPageAsset,
	renderSignedInAppContext,
	mintPageNonce,
} from '@agent-collaboration/sign-in-core/better-auth';

import { appBffRefusal, respondToBffProxy } from '#app-host-cloudflare/bff-proxy';
import { appMutationIsSameOrigin } from '#app-host-cloudflare/csrf-wall';
import { appRedirect, respondToAppOAuth } from '#app-host-cloudflare/oauth-routes';
import {
	appSessionCookieName,
	appSetCookie,
	readNamedAppCookie,
	readAppSession,
} from '#app-host-cloudflare/session-cookie';
import {
	appWorkerConfiguration,
	type AppWorkerBindings,
} from '#app-host-cloudflare/worker-configuration';
import { createAppRequestObserver } from '#app-host-cloudflare/worker-tracer';
export type { AppWorkerBindings };
const observeRequest = createAppRequestObserver();
let cachedConfiguration:
	| {
			readonly rawConfiguration: string;
			readonly rawKeys: string;
			readonly rawSecret: string;
			readonly parsed: ReturnType<typeof appWorkerConfiguration>;
	  }
	| undefined;
function readAppConfiguration(
	bindings: AppWorkerBindings,
): ReturnType<typeof appWorkerConfiguration> {
	if (
		cachedConfiguration?.rawConfiguration === bindings.APP_CONFIGURATION &&
		cachedConfiguration.rawKeys === bindings.APP_SESSION_KEYS &&
		cachedConfiguration.rawSecret === bindings.APP_OAUTH_CLIENT_SECRET
	)
		return cachedConfiguration.parsed;
	const parsed = appWorkerConfiguration(bindings);
	Object.freeze(parsed.configuration);
	for (const key of parsed.keys) Object.freeze(key);
	Object.freeze(parsed.keys);
	Object.freeze(parsed);
	cachedConfiguration = {
		rawConfiguration: bindings.APP_CONFIGURATION,
		rawKeys: bindings.APP_SESSION_KEYS,
		rawSecret: bindings.APP_OAUTH_CLIENT_SECRET,
		parsed,
	};
	return parsed;
}
function isSignedInAppDocument(pathname: string): boolean {
	return (
		pathname === '/' ||
		pathname === '/people' ||
		['/approvals', '/boards', '/machines', '/organization-admin', '/settings'].some(
			(prefix) => pathname === prefix || pathname.startsWith(prefix + '/'),
		)
	);
}
function localNotFound(): Response {
	return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
}

export function createAppRequestHandler(
	bindings: AppWorkerBindings,
	runtime: {
		readonly crypto: Crypto;
		readonly now: () => number;
		readonly waitUntil?: (work: Promise<unknown>) => void;
		readonly highResNow?: () => number;
		readonly observeRequest?: typeof observeRequest;
	} = { crypto, now: Date.now },
): (request: Request) => Promise<Response> {
	const parsed = readAppConfiguration(bindings);
	const context = { ...parsed, bindings, ...runtime };
	const { configuration } = parsed;
	function documentRefusal(refusal: AuthBffRefusal, url: URL): Response {
		switch (refusal.kind) {
			case 'session-revoked':
			case 'session-expired':
				return appRedirect(
					'/auth/login?returnTo=' + encodeURIComponent(url.pathname + url.search),
					[appSetCookie(appSessionCookieName, '', 0)],
				);
			case 'not-member':
				return appRedirect(configuration.authOrigin + '/owner-ready');
			case 'rate-limited':
			case 'role-insufficient':
			case 'second-factor-required':
			case 'unavailable':
				return appBffRefusal(refusal);
			default:
				return refusal satisfies never;
		}
	}
	async function dispatch(
		request: Request,
		observation: ReturnType<typeof observeRequest>,
	): Promise<Response> {
		try {
			const url = new URL(request.url);
			if (url.origin !== configuration.appOrigin) return new Response(null, { status: 400 });
			const mutation = request.method !== 'GET' && request.method !== 'HEAD';
			if (mutation && !appMutationIsSameOrigin(request, configuration.appOrigin))
				return Response.json(
					{ error: 'not-allowed' },
					{ status: 403, headers: { 'cache-control': 'no-store' } },
				);
			const asset = await serveCachedPageAsset(
				request,
				typeof caches !== 'undefined' && 'default' in caches ? caches.default : undefined,
				(work) => runtime.waitUntil?.(work),
			);
			if (asset !== null) return asset;
			const oauth = await respondToAppOAuth(request, context);
			if (oauth !== null) return oauth;
			if (request.method === 'GET' && ['/me', '/device', '/owner-ready'].includes(url.pathname))
				return appRedirect(new URL(url.pathname + url.search, configuration.authOrigin).href);
			if (request.method === 'GET' && url.pathname === '/signed-out')
				return new Response('Signed out.', {
					headers: {
						'content-type': 'text/plain; charset=utf-8',
						'cache-control': 'no-store',
						'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
					},
				});
			if (
				request.method === 'GET' &&
				!url.pathname.startsWith('/api/') &&
				!['/ws/web-token', '/auth/sign-out'].includes(url.pathname) &&
				!isSignedInAppDocument(url.pathname)
			)
				return localNotFound();
			const cookie = readNamedAppCookie(request, appSessionCookieName);
			const session =
				cookie === null
					? null
					: await readAppSession(cookie, runtime.now(), {
							keys: parsed.keys,
							appOrigin: configuration.appOrigin,
							crypto: runtime.crypto,
						});
			if (session === null) {
				const clear = appSetCookie(appSessionCookieName, '', 0);
				return url.pathname.startsWith('/api/') || url.pathname === '/ws/web-token' || mutation
					? Response.json(
							{ kind: 'signed-out', signInLocation: '/auth/login' },
							{ status: 401, headers: { 'cache-control': 'no-store', 'set-cookie': clear } },
						)
					: appRedirect('/auth/login?returnTo=' + encodeURIComponent(url.pathname + url.search), [
							clear,
						]);
			}
			const bff = bindings.AUTH_BFF;
			const timedBff: AppWorkerBindings['AUTH_BFF'] = {
				readSignedInRouteContext: (input) =>
					observation.measure('readSignedInRouteContext', () =>
						bff.readSignedInRouteContext(input),
					),
				mintPersonLinkWebToken: (input) =>
					observation.measure('mintPersonLinkWebToken', () => bff.mintPersonLinkWebToken(input)),
				verifySession: (input) => bff.verifySession(input),
				executeOrganizationAction: (input) => bff.executeOrganizationAction(input),
				revokeSession: (input) => bff.revokeSession(input),
			};
			const proxied = await respondToBffProxy(request, session, {
				...context,
				bindings: { ...bindings, AUTH_BFF: timedBff },
			});
			if (proxied !== null) return proxied;
			if (request.method !== 'GET' || !isSignedInAppDocument(url.pathname)) return localNotFound();
			if (url.pathname === '/') return appRedirect('/approvals');
			const route = url.pathname + url.search;
			const result = await timedBff.readSignedInRouteContext({
				sid: uuid7Schema.parse(session.sid),
				sub: personIdSchema.parse(session.sub),
				route,
			});
			if (!result.ok) return documentRefusal(result.refusal, url);
			return await observation.measure('renderSignedInAppContext', async () =>
				renderSignedInAppContext({
					nonce: mintPageNonce(runtime.crypto),
					state: {
						...result.context,
						authOrigin: configuration.authOrigin,
						centralWebSocketOrigin: configuration.centralWebSocketOrigin,
					},
				}),
			);
		} catch {
			return Response.json(
				{ kind: 'unavailable' },
				{ status: 503, headers: { 'cache-control': 'no-store' } },
			);
		}
	}
	return async (request): Promise<Response> => {
		const observation = (runtime.observeRequest ?? observeRequest)(
			request,
			runtime.highResNow ?? (() => performance.now()),
		);
		return observation.finish(await dispatch(request, observation));
	};
}
export default {
	async fetch(
		request: Request,
		bindings: AppWorkerBindings,
		execution?: Pick<ExecutionContext, 'waitUntil'>,
	): Promise<Response> {
		try {
			return await createAppRequestHandler(bindings, {
				crypto,
				now: Date.now,
				waitUntil: (work) => execution?.waitUntil(work),
			})(request);
		} catch {
			return Response.json(
				{ kind: 'unavailable' },
				{ status: 503, headers: { 'cache-control': 'no-store' } },
			);
		}
	},
};
