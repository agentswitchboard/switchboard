import {
	createAkpJwksCacheGuard,
	uuid7Schema,
	personIdSchema,
} from '@agent-collaboration/sign-in-core';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';

import { returnToSchema } from '#app-host-cloudflare/return-to';
import {
	appSessionCookieName,
	oauthTransactionCookieName,
	appSetCookie,
	encodeCookieBytes,
	readNamedAppCookie,
	readOAuthTransaction,
	sealAppSession,
	sealOAuthTransaction,
	type AppSessionKeys,
	type OAuthTransaction,
} from '#app-host-cloudflare/session-cookie';
import type {
	AppConfiguration,
	AppWorkerBindings,
} from '#app-host-cloudflare/worker-configuration';

const issuerKeys = new Map<string, ReturnType<typeof createAkpJwksCacheGuard>>();
export interface AppRequestContext {
	readonly configuration: AppConfiguration;
	readonly bindings: AppWorkerBindings;
	readonly keys: AppSessionKeys;
	readonly clientSecret: string;
	readonly crypto: Crypto;
	readonly now: () => number;
}
export function appRedirect(location: string, cookies: readonly string[] = []): Response {
	const headers = new Headers({
		location,
		'cache-control': 'no-store',
		'referrer-policy': 'no-referrer',
	});
	for (const cookie of cookies) headers.append('set-cookie', cookie);
	return new Response(null, { status: 303, headers });
}
function transactionRefusal(status: 400 | 401 | 503 = 400): Response {
	return Response.json(
		{ error: 'authorization-refused' },
		{
			status,
			headers: {
				'cache-control': 'no-store',
				'set-cookie': appSetCookie(oauthTransactionCookieName, '', 0),
			},
		},
	);
}
export async function respondToAppOAuth(
	request: Request,
	context: AppRequestContext,
): Promise<Response | null> {
	const { configuration, bindings, keys } = context;
	const url = new URL(request.url);
	if (!['/auth/login', '/auth/step-up', '/auth/callback'].includes(url.pathname)) return null;
	if (request.method !== 'GET') return transactionRefusal();
	if (
		url.searchParams.getAll('returnTo').length > 1 ||
		(url.searchParams.has('returnTo') &&
			!returnToSchema.safeParse(url.searchParams.get('returnTo')).success)
	)
		return transactionRefusal();
	const authority = { keys, appOrigin: configuration.appOrigin, crypto: context.crypto };
	if (url.pathname !== '/auth/callback') {
		const parameters = z
			.strictObject({
				returnTo: returnToSchema.optional(),
				fresh: z.literal('1').optional(),
				max_age: z.coerce.number().int().nonnegative().optional(),
				acr_values: z.enum(['urn:switchboard:2fa:any', 'urn:switchboard:2fa:passkey']).optional(),
			})
			.safeParse(Object.fromEntries(url.searchParams));
		if (
			!parameters.success ||
			[...url.searchParams.keys()].some((name) => url.searchParams.getAll(name).length > 1)
		)
			return transactionRefusal();
		const fresh = parameters.data.fresh === '1';
		if (
			fresh &&
			(url.pathname !== '/auth/step-up' ||
				parameters.data.acr_values !== 'urn:switchboard:2fa:passkey' ||
				parameters.data.max_age !== undefined)
		)
			return transactionRefusal();
		const issuedAt = context.now();
		const transaction: OAuthTransaction = {
			state: encodeCookieBytes(context.crypto.getRandomValues(new Uint8Array(32))),
			codeVerifier: encodeCookieBytes(context.crypto.getRandomValues(new Uint8Array(32))),
			returnTo: parameters.data.returnTo ?? '/',
			issuedAt,
			...(url.pathname === '/auth/step-up'
				? {
						requiredAcr: parameters.data.acr_values ?? 'urn:switchboard:2fa:any',
						maxAge: fresh ? 60 : (parameters.data.max_age ?? 300),
						...(fresh ? { minAuthTime: Math.floor(issuedAt / 1000) } : {}),
					}
				: {}),
		};
		const authorization = new URL('/api/auth/oauth2/authorize', configuration.authOrigin);
		authorization.search = new URLSearchParams({
			client_id: configuration.clientId,
			response_type: 'code',
			redirect_uri: configuration.appOrigin + '/auth/callback',
			resource: configuration.appOrigin,
			scope: 'web:session',
			state: transaction.state,
			code_challenge: encodeCookieBytes(
				new Uint8Array(
					await context.crypto.subtle.digest(
						'SHA-256',
						new TextEncoder().encode(transaction.codeVerifier),
					),
				),
			),
			code_challenge_method: 'S256',
			...(transaction.requiredAcr === undefined ? {} : { acr_values: transaction.requiredAcr }),
			...(transaction.minAuthTime === undefined
				? {}
				: { min_auth_time: String(transaction.minAuthTime) }),
			...(transaction.maxAge === undefined ? {} : { max_age: String(transaction.maxAge) }),
		}).toString();
		return appRedirect(authorization.href, [
			appSetCookie(
				oauthTransactionCookieName,
				await sealOAuthTransaction(transaction, authority),
				300,
			),
		]);
	}
	const rawTransaction = readNamedAppCookie(request, oauthTransactionCookieName);
	const transaction =
		rawTransaction === null
			? null
			: await readOAuthTransaction(rawTransaction, context.now(), authority);
	const callback = z
		.strictObject({
			code: z.string().min(1),
			state: z.string().min(1),
			iss: z.string().optional(),
			returnTo: returnToSchema.optional(),
		})
		.safeParse(Object.fromEntries(url.searchParams));
	if (
		transaction === null ||
		!callback.success ||
		[...url.searchParams.keys()].some((name) => url.searchParams.getAll(name).length > 1) ||
		callback.data.state !== transaction.state ||
		(callback.data.iss !== undefined && callback.data.iss !== configuration.authOrigin) ||
		(callback.data.returnTo !== undefined && callback.data.returnTo !== transaction.returnTo)
	)
		return transactionRefusal();
	try {
		const response = await bindings.AUTH_HTTP.fetch(
			new Request(new URL('/api/auth/oauth2/token', configuration.authOrigin), {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					authorization:
						'Basic ' +
						btoa(
							`${encodeURIComponent(configuration.clientId)}:${encodeURIComponent(context.clientSecret)}`,
						),
				},
				body: new URLSearchParams({
					grant_type: 'authorization_code',
					code: callback.data.code,
					code_verifier: transaction.codeVerifier,
					redirect_uri: configuration.appOrigin + '/auth/callback',
					resource: configuration.appOrigin,
				}).toString(),
			}),
		);
		if (!response.ok) return transactionRefusal(401);
		const token = z
			.object({ access_token: z.string(), refresh_token: z.never().optional() })
			.parse(await response.json()).access_token;
		const jwksResponse = await bindings.AUTH_JWKS.fetch(
			new Request(new URL('/api/auth/jwks', configuration.authOrigin)),
		);
		if (!jwksResponse.ok) return transactionRefusal(503);
		const guard = issuerKeys.get(configuration.authOrigin) ?? createAkpJwksCacheGuard();
		issuerKeys.set(configuration.authOrigin, guard);
		const jwks = guard.accept(await jwksResponse.json(), context.now());
		if (!jwks.ok) return transactionRefusal(503);
		const verified = await jwtVerify(token, createLocalJWKSet({ keys: [...jwks.document.keys] }), {
			algorithms: ['ML-DSA-65'],
			typ: 'at+jwt',
			issuer: configuration.authOrigin,
			audience: configuration.appOrigin,
			currentDate: new Date(context.now()),
		});
		const claims = z
			.object({
				sub: personIdSchema,
				sid: uuid7Schema,
				aud: z.literal(configuration.appOrigin),
				client_id: z.literal(configuration.clientId),
				azp: z.literal(configuration.clientId),
				iat: z.number().int(),
				exp: z.number().int(),
				second_factor_at: z.number().int().optional(),
				second_factor_method: z.enum(['passkey', 'totp', 'backup-code']).optional(),
			})
			.parse(verified.payload);
		if (
			claims.exp <= claims.iat ||
			claims.exp - claims.iat > 300 ||
			claims.iat * 1000 > context.now()
		)
			return transactionRefusal();
		if (
			transaction.minAuthTime !== undefined &&
			(claims.second_factor_at === undefined || claims.second_factor_at < transaction.minAuthTime)
		)
			return transactionRefusal(401);
		if (
			transaction.requiredAcr !== undefined &&
			(claims.second_factor_at === undefined ||
				claims.second_factor_method === undefined ||
				claims.second_factor_at * 1000 > context.now() ||
				context.now() - claims.second_factor_at * 1000 > (transaction.maxAge ?? 300) * 1000 ||
				(transaction.requiredAcr === 'urn:switchboard:2fa:passkey' &&
					claims.second_factor_method !== 'passkey'))
		)
			return transactionRefusal(401);
		const live = await bindings.AUTH_BFF.verifySession({ sid: claims.sid, sub: claims.sub });
		if (!live.ok && live.refusal.kind === 'not-member')
			return appRedirect(configuration.authOrigin + '/owner-ready', [
				appSetCookie(oauthTransactionCookieName, '', 0),
			]);
		if (!live.ok) return transactionRefusal(live.refusal.kind === 'unavailable' ? 503 : 401);
		const sealed = await sealAppSession(
			{
				sub: claims.sub,
				sid: claims.sid,
				issuedAt: context.now(),
				authSessionExpiresAtMs: live.authSessionExpiresAtMs,
			},
			authority,
		);
		return appRedirect(transaction.returnTo, [
			appSetCookie(
				appSessionCookieName,
				sealed.value,
				(sealed.session.expiresAt - context.now()) / 1000,
			),
			appSetCookie(oauthTransactionCookieName, '', 0),
		]);
	} catch {
		return transactionRefusal();
	}
}
