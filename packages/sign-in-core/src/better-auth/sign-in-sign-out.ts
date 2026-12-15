import type { BetterAuthPlugin } from '@better-auth/core';
import { createAuthEndpoint } from 'better-auth/api';
import { deleteSessionCookie } from 'better-auth/cookies';
import { z } from 'zod';

import { verifyEndSessionProof } from '#sign-in-core/better-auth/end-session-proof';
import { isSameOriginSignInPost } from '#sign-in-core/better-auth/sign-in-cookie-origin';
import type { FirstPartyWebClientConfig } from '#sign-in-core/contracts/deployment-configuration';
import {
	signOutFailureMessage,
	switchboardSignOutPath,
	switchboardEndSessionPath,
} from '#sign-in-core/contracts/sign-in-navigation';
import type { SignInClock } from '#sign-in-core/contracts/sign-in-platform';
import type { PersonSessionRecords } from '#sign-in-core/storage/models/person-session-records';

const noStore = { 'cache-control': 'no-store' };
const signOutEndpointPath = switchboardSignOutPath.slice('/api/auth'.length);

function signOutFailure(): Response {
	return Response.json({ error: signOutFailureMessage }, { status: 503, headers: noStore });
}

/** Resolve the signed cookie before reading exactly that token's row. A normal
 * live-session read can conflate expiry, missing rows and store failures. */
export function createSignInSignOutPlugin(props: {
	readonly issuer: string;
	readonly sessions: Pick<PersonSessionRecords, 'sessionRowByToken'>;
	readonly webClients?: readonly FirstPartyWebClientConfig[];
	readonly endSessionSigningKey?: string;
	readonly clock?: SignInClock;
}): BetterAuthPlugin {
	const switchboardSignOut = createAuthEndpoint(
		signOutEndpointPath,
		// The signed cookie is the only input. Skip the provider's JSON body gate
		// so both native forms and bodyless fetches reach the origin check.
		{ method: 'POST', requireHeaders: true, disableBody: true },
		async (context): Promise<Response> => {
			if (!isSameOriginSignInPost(context.method, context.headers, props.issuer))
				return Response.json({ error: 'not-allowed' }, { status: 403, headers: noStore });

			try {
				const token = await context.getSignedCookie(
					context.context.authCookies.sessionToken.name,
					context.context.secret,
				);
				if (typeof token !== 'string' || token.length === 0)
					return Response.json({ error: 'unauthorized' }, { status: 401, headers: noStore });

				const before = await props.sessions.sessionRowByToken(token);
				if (before.kind === 'store-unavailable') return signOutFailure();
				if (before.value.kind === 'present') {
					// The provider's composed session adapter deletes and advances the
					// retained authorization revisions in the same fenced batch.
					await context.context.internalAdapter.deleteSession(token);
					const after = await props.sessions.sessionRowByToken(token);
					if (after.kind === 'store-unavailable' || after.value.kind !== 'absent')
						return signOutFailure();
				}
				deleteSessionCookie(context);
				const headers = new Headers(context.responseHeaders ?? undefined);
				headers.set('cache-control', 'no-store');
				headers.set('location', '/sign-in');
				return new Response(null, { status: 303, headers });
			} catch {
				return signOutFailure();
			}
		},
	);
	const switchboardEndSession = createAuthEndpoint(
		switchboardEndSessionPath.slice('/api/auth'.length),
		{ method: 'GET', requireHeaders: true, query: z.unknown() },
		async (context): Promise<Response> => {
			const refuse = (status: 400 | 403 | 503): Response =>
				Response.json({ error: 'end-session-refused' }, { status, headers: noStore });
			if (props.endSessionSigningKey === undefined || props.clock === undefined) return refuse(503);
			const query = z
				.strictObject({
					end_session_proof: z.string().min(1),
					post_logout_redirect_uri: z.string().min(1),
				})
				.safeParse(context.query);
			if (!query.success) return refuse(400);
			const redirectUri = query.data.post_logout_redirect_uri;
			if (
				!(props.webClients ?? []).some(
					(client) => new URL(client.postLogoutRedirectPath, client.origin).href === redirectUri,
				)
			)
				return refuse(403);
			const proof = await verifyEndSessionProof({
				proof: query.data.end_session_proof,
				issuer: props.issuer,
				key: props.endSessionSigningKey,
				now: props.clock.now(),
			});
			if (proof.kind !== 'verified') return refuse(403);
			try {
				const cookieName = context.context.authCookies.sessionToken.name;
				const cookies = (context.headers.get('cookie') ?? '')
					.split(';')
					.filter((part) => part.trimStart().startsWith(`${cookieName}=`));
				if (cookies.length > 1) return refuse(403);
				if (cookies.length === 1) {
					const token = await context.getSignedCookie(cookieName, context.context.secret);
					if (typeof token !== 'string' || token.length === 0) return refuse(403);
					const row = await props.sessions.sessionRowByToken(token);
					if (row.kind === 'store-unavailable') return refuse(503);
					if (row.value.kind === 'present') {
						if (row.value.id !== proof.claims.sid) return refuse(403);
						await context.context.internalAdapter.deleteSession(token);
						const after = await props.sessions.sessionRowByToken(token);
						if (after.kind === 'store-unavailable' || after.value.kind !== 'absent')
							return refuse(503);
					}
				}
				deleteSessionCookie(context);
				const headers = new Headers(context.responseHeaders ?? undefined);
				headers.set('location', redirectUri);
				headers.set('cache-control', 'no-store');
				return new Response(null, { status: 303, headers });
			} catch {
				return refuse(503);
			}
		},
	);
	return {
		id: 'switchboard-sign-out',
		endpoints: {
			switchboardSignOut,
			...((props.webClients?.length ?? 0) === 0 ? {} : { switchboardEndSession }),
		},
	};
}
