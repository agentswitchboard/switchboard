import { createAuthEndpoint } from 'better-auth/api';
import { getCookies, parseCookies } from 'better-auth/cookies';
import { constantTimeEqual, makeSignature } from 'better-auth/crypto';

import type { OrganizationSessionView } from '#sign-in-core/organizations/person-organization-context';
import type { PersonSessionRecords } from '#sign-in-core/storage/models/person-session-records';

type ReadShellSessionEndpoint = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'GET'; requireHeaders: true },
		OrganizationSessionView
	>
>;

/** Shell entry verifies the native cookie without invoking session refresh or expiry cleanup. */
export function createShellSessionPlugin(
	sessions: Pick<PersonSessionRecords, 'readLiveSessionByToken'>,
): {
	readonly id: 'switchboard-shell-session';
	readonly endpoints: { readonly readShellSession: ReadShellSessionEndpoint };
} {
	return {
		id: 'switchboard-shell-session',
		endpoints: {
			readShellSession: createAuthEndpoint.serverOnly(
				{ method: 'GET', requireHeaders: true },
				async (context): Promise<OrganizationSessionView> => {
					const token = await context.getSignedCookie(
						context.context.authCookies.sessionToken.name,
						context.context.secret,
					);
					if (typeof token !== 'string' || token.length === 0) return { kind: 'signed-out' };
					const stored = await sessions.readLiveSessionByToken(token);
					if (stored.kind === 'store-unavailable') return { kind: 'unavailable' };
					return stored.value === null
						? { kind: 'signed-out' }
						: { kind: 'session', value: stored.value };
				},
			),
		},
	};
}

/** Verify the native cookie before opening a provider, whose initialization seeds OAuth clients. */
export async function verifiedSessionCookie(
	headers: Headers,
	issuer: string,
	secret: string,
): Promise<string | null> {
	const name = getCookies({ baseURL: issuer }).sessionToken.name;
	const value = parseCookies(headers.get('cookie') ?? '').get(name);
	if (!value) return null;
	const separator = value.lastIndexOf('.');
	if (separator < 1) return null;
	const token = value.slice(0, separator);
	const signature = value.slice(separator + 1);
	if (signature.length !== 44 || !signature.endsWith('=')) return null;
	return constantTimeEqual(signature, await makeSignature(token, secret)) ? token : null;
}
