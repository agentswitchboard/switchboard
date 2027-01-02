import {
	organizationIdSchema,
	personIdSchema,
	uuid7Schema,
} from '@agent-collaboration/sign-in-core';
import {
	authBffRefusalStatus,
	signInAssetsVersion,
	signInAssetVersionHeader,
	organizationBffActionSchema,
	respondToUiComposeRequest,
	type AuthBffRefusal,
} from '@agent-collaboration/sign-in-core/better-auth';
import { z } from 'zod';

import { appRedirect, type AppRequestContext } from '#app-host-cloudflare/oauth-routes';
import {
	appSessionCookieName,
	appSetCookie,
	type AppSession,
} from '#app-host-cloudflare/session-cookie';

export function appBffRefusal(refusal: AuthBffRefusal): Response {
	const body =
		refusal.kind === 'second-factor-required'
			? {
					code: 'SECOND_FACTOR_REQUIRED',
					message: 'secondFactorRequired',
					maxAgeSeconds: refusal.maxAgeSeconds,
					acr: refusal.acr,
				}
			: { kind: refusal.kind === 'unavailable' ? 'unavailable' : 'refused' };
	return Response.json(body, {
		status: authBffRefusalStatus(refusal),
		headers: {
			'cache-control': 'no-store',
			...(refusal.kind === 'rate-limited'
				? { 'retry-after': String(refusal.retryAfterSeconds) }
				: {}),
		},
	});
}
export async function respondToBffProxy(
	request: Request,
	session: AppSession,
	context: AppRequestContext,
): Promise<Response | null> {
	const handle = { sid: uuid7Schema.parse(session.sid), sub: personIdSchema.parse(session.sub) };
	const url = new URL(request.url);
	const bff = context.bindings.AUTH_BFF;
	if (url.pathname === '/api/ui/compose') {
		let refusal: Response | undefined;
		const response = await respondToUiComposeRequest({
			request,
			expectedOrigin: context.configuration.appOrigin,
			readAccount: async () => {
				const live = await bff.verifySession(handle);
				if (live.ok) return live.account;
				refusal = appBffRefusal(live.refusal);
				return null;
			},
			composerProxy: { kind: 'service-binding', service: context.bindings.COMPOSER_PROXY },
			checkRateLimit: async (person) =>
				(await context.bindings.COMPOSER_REQUESTS.limit({ key: person.userId })).success
					? { allowed: true }
					: { allowed: false, retryAfterSeconds: 60 },
		});
		return refusal ?? response;
	}
	if (url.pathname === '/auth/sign-out') {
		if (request.method !== 'POST')
			return new Response(null, { status: 405, headers: { allow: 'POST' } });
		const revoked = await bff.revokeSession({
			...handle,
			postLogoutRedirectUri: new URL(
				context.configuration.postLogoutRedirectPath,
				context.configuration.appOrigin,
			).href,
		});
		if (!revoked.ok) {
			if (revoked.refusal.kind !== 'session-revoked' && revoked.refusal.kind !== 'session-expired')
				return appBffRefusal(revoked.refusal);
			const clear = appSetCookie(appSessionCookieName, '', 0);
			return request.headers.get('accept')?.includes('application/json')
				? Response.json(
						{ endSessionUrl: context.configuration.postLogoutRedirectPath },
						{ headers: { 'cache-control': 'no-store', 'set-cookie': clear } },
					)
				: appRedirect(context.configuration.postLogoutRedirectPath, [clear]);
		}
		return request.headers.get('accept')?.includes('application/json')
			? Response.json(
					{ endSessionUrl: revoked.endSessionUrl },
					{
						headers: {
							'cache-control': 'no-store',
							'set-cookie': appSetCookie(appSessionCookieName, '', 0),
						},
					},
				)
			: appRedirect(revoked.endSessionUrl, [appSetCookie(appSessionCookieName, '', 0)]);
	}
	if (url.pathname === '/api/fleet/signed-in-route-context') {
		if (
			request.method !== 'GET' ||
			url.searchParams.size !== 1 ||
			url.searchParams.getAll('route').length !== 1
		)
			return Response.json({ kind: 'refused' }, { status: 400 });
		const route = url.searchParams.get('route');
		if (route === null) return Response.json({ kind: 'refused' }, { status: 400 });
		const result = await bff.readSignedInRouteContext({ ...handle, route });
		const headers = {
			'cache-control': 'no-store',
			[signInAssetVersionHeader]: signInAssetsVersion,
		};
		if (!result.ok && result.refusal.kind === 'not-member')
			return Response.json(
				{ kind: 'redirect', location: '/owner-ready' },
				{ status: 403, headers },
			);
		const response = result.ok
			? Response.json(
					{ ...result.context, authOrigin: context.configuration.authOrigin },
					{ headers },
				)
			: appBffRefusal(result.refusal);
		if (response.status === 403)
			response.headers.set(signInAssetVersionHeader, signInAssetsVersion);
		return response;
	}
	const scopedMint = /^\/api\/fleet\/organizations\/([^/]+)\/ws\/web-token$/u.exec(url.pathname);
	if (url.pathname === '/ws/web-token' || scopedMint !== null) {
		if (request.method !== 'POST')
			return new Response(null, { status: 405, headers: { allow: 'POST' } });
		const body: unknown = await request.json().catch(() => undefined);
		const input = z
			.strictObject({ organizationId: organizationIdSchema })
			.safeParse(scopedMint === null ? body : { organizationId: scopedMint[1] });
		if (
			!input.success ||
			(scopedMint !== null &&
				!z.strictObject({ previousAttempt: z.literal('not-opened').optional() }).safeParse(body)
					.success)
		)
			return Response.json({ error: 'invalid-request' }, { status: 400 });
		const result = await bff.mintPersonLinkWebToken({
			...handle,
			organizationId: input.data.organizationId,
		});
		return result.ok
			? Response.json(
					{
						token: result.token,
						url: `${context.configuration.centralWebSocketOrigin}/v1/organizations/${input.data.organizationId}/ws/web`,
					},
					{ headers: { 'cache-control': 'no-store' } },
				)
			: appBffRefusal(result.refusal);
	}
	const actionName = /^\/api\/auth\/organization\/([^/]+)$/u.exec(url.pathname)?.[1];
	if (actionName !== undefined) {
		const get = actionName === 'self-context' || actionName === 'people-list';
		if (request.method !== (get ? 'GET' : 'POST'))
			return new Response(null, { status: 405, headers: { allow: get ? 'GET' : 'POST' } });
		const supplied: unknown = get
			? Object.fromEntries(url.searchParams)
			: await request.json().catch(() => undefined);
		const fields = z.record(z.string(), z.unknown()).safeParse(supplied);
		if (!fields.success) return Response.json({ error: 'invalid-request' }, { status: 400 });
		const action = organizationBffActionSchema.safeParse({ ...fields.data, kind: actionName });
		if (!action.success) return Response.json({ error: 'invalid-request' }, { status: 400 });
		const result = await bff.executeOrganizationAction({ ...handle, action: action.data });
		return result.ok
			? Response.json(result.payload, {
					status: result.status,
					headers: { 'cache-control': 'no-store' },
				})
			: appBffRefusal(result.refusal);
	}
	return null;
}
