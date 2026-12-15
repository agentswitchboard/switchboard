import { personIdSchema, uuid7Schema } from '@agent-collaboration/sign-in-core';
import {
	pageAssetResponse,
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

export type { AppWorkerBindings };
export function createAppRequestHandler(
	bindings: AppWorkerBindings,
	runtime: { readonly crypto: Crypto; readonly now: () => number } = { crypto, now: Date.now },
): (request: Request) => Promise<Response> {
	const parsed = appWorkerConfiguration(bindings);
	const context = { ...parsed, bindings, ...runtime };
	const { configuration } = parsed;
	return async (request): Promise<Response> => {
		try {
			const url = new URL(request.url);
			if (url.origin !== configuration.appOrigin) return new Response(null, { status: 400 });
			const mutation = request.method !== 'GET' && request.method !== 'HEAD';
			if (mutation && !appMutationIsSameOrigin(request, configuration.appOrigin))
				return Response.json(
					{ error: 'not-allowed' },
					{ status: 403, headers: { 'cache-control': 'no-store' } },
				);
			const asset = pageAssetResponse(request);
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
			const proxied = await respondToBffProxy(request, session, context);
			if (proxied !== null) return proxied;
			if (request.method !== 'GET') return new Response(null, { status: 404 });
			if (url.pathname === '/') return appRedirect('/approvals');
			const live = await bindings.AUTH_BFF.verifySession({
				sid: uuid7Schema.parse(session.sid),
				sub: personIdSchema.parse(session.sub),
			});
			if (!live.ok) return appBffRefusal(live.refusal);
			const route = url.pathname === '/' ? '/approvals' : url.pathname + url.search;
			const result = await bindings.AUTH_BFF.readSignedInRouteContext({
				sid: uuid7Schema.parse(session.sid),
				sub: personIdSchema.parse(session.sub),
				route,
			});
			if (!result.ok) return appBffRefusal(result.refusal);
			return renderSignedInAppContext({
				nonce: mintPageNonce(runtime.crypto),
				state: {
					...result.context,
					authOrigin: configuration.authOrigin,
					centralWebSocketOrigin: configuration.centralWebSocketOrigin,
				},
			});
		} catch {
			return Response.json(
				{ kind: 'unavailable' },
				{ status: 503, headers: { 'cache-control': 'no-store' } },
			);
		}
	};
}
export default {
	async fetch(request: Request, bindings: AppWorkerBindings): Promise<Response> {
		try {
			return await createAppRequestHandler(bindings)(request);
		} catch {
			return Response.json(
				{ kind: 'unavailable' },
				{ status: 503, headers: { 'cache-control': 'no-store' } },
			);
		}
	},
};
