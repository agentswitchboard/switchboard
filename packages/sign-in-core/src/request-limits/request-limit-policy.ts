import { z } from 'zod';

import {
	matchMcpPortalMintPath,
	matchMcpSessionMintPath,
} from '#sign-in-core/contracts/mcp-portal-mint';
import { matchPersonLinkTokenPath } from '#sign-in-core/contracts/person-link-mint';
import { connectorOAuthCallbackPath } from '#sign-in-core/mcp-portal-callback/connector-callback-path';
import { stagingVerificationOwnerSessionPath } from '#sign-in-core/staging-verification/staging-verification-request';

export const signInRequestClassSchema = z.enum([
	'sign-in',
	'callback-passkey',
	'second-factor-code',
	'device-code-entry',
	'device-decision',
	'device-code-request',
	'oauth-token',
	'person-link-token',
	'mcp-session-token-ingress',
	'mcp-session-token',
	'staging-verification-entry',
	'service-page',
	'other',
]);
export type SignInRequestClass = z.infer<typeof signInRequestClassSchema>;

const signInAttemptsLimit = { max: 10, windowSeconds: 60 } as const;
const authRequestsLimit = { max: 300, windowSeconds: 60 } as const;
/** H3: a token mint is as costly as a token grant, so it gets the oauth-token rate (30 per 60 s). */
const personLinkTokensLimit = { max: 30, windowSeconds: 60 } as const;

interface RequestLimitPolicy {
	readonly binding: 'SIGN_IN_ATTEMPTS' | 'AUTH_REQUESTS' | 'PERSON_LINK_TOKENS';
	readonly outer: { readonly max: number; readonly windowSeconds: 60 };
	readonly provider: { readonly max: number; readonly windowSeconds: number };
}
/** R52 owns the inventory and values. Classifying a future device route here
 * grants no route: the public offering fence remains a separate authority. */
export const signInRequestPolicies = {
	'sign-in': {
		binding: 'SIGN_IN_ATTEMPTS',
		outer: signInAttemptsLimit,
		provider: { max: 3, windowSeconds: 10 },
	},
	'callback-passkey': {
		binding: 'SIGN_IN_ATTEMPTS',
		outer: signInAttemptsLimit,
		provider: { max: 10, windowSeconds: 60 },
	},
	'second-factor-code': {
		binding: 'SIGN_IN_ATTEMPTS',
		outer: signInAttemptsLimit,
		provider: { max: 5, windowSeconds: 60 },
	},
	'device-code-entry': {
		binding: 'SIGN_IN_ATTEMPTS',
		outer: signInAttemptsLimit,
		provider: { max: 5, windowSeconds: 60 },
	},
	'device-decision': {
		binding: 'SIGN_IN_ATTEMPTS',
		outer: signInAttemptsLimit,
		provider: { max: 10, windowSeconds: 60 },
	},
	'device-code-request': {
		binding: 'SIGN_IN_ATTEMPTS',
		outer: signInAttemptsLimit,
		provider: { max: 5, windowSeconds: 60 },
	},
	'oauth-token': {
		binding: 'AUTH_REQUESTS',
		outer: authRequestsLimit,
		provider: { max: 30, windowSeconds: 60 },
	},
	/**
	 * Both person-link mint routes share this one bucket per address. Neither reaches the provider
	 * handler, so the outer counter is the one that limits them: its own binding, at the rate the
	 * provider gives `oauth-token`.
	 */
	'person-link-token': {
		binding: 'PERSON_LINK_TOKENS',
		outer: personLinkTokensLimit,
		provider: personLinkTokensLimit,
	},
	/**
	 * Every machine session mint of one address, counted before its credential is known. Several
	 * Macs share an office address, so this only bounds a flood.
	 */
	'mcp-session-token-ingress': {
		binding: 'AUTH_REQUESTS',
		outer: authRequestsLimit,
		provider: authRequestsLimit,
	},
	/**
	 * The mint's own limit, which its route counts itself: by enrollment once the machine token is
	 * verified, and by address only for a request that brought no valid one. No path classifies
	 * here, and the class prefix keeps its keys apart from the person mints on the same binding.
	 */
	'mcp-session-token': {
		binding: 'PERSON_LINK_TOKENS',
		outer: personLinkTokensLimit,
		provider: personLinkTokensLimit,
	},
	/**
	 * Tier-1 staging only: an offered staging verification entry spends the sign-in attempts budget
	 * in its own bucket. It never reaches the provider handler, so the outer count is its limit.
	 */
	'staging-verification-entry': {
		binding: 'SIGN_IN_ATTEMPTS',
		outer: signInAttemptsLimit,
		provider: signInAttemptsLimit,
	},
	'service-page': {
		binding: 'AUTH_REQUESTS',
		outer: authRequestsLimit,
		provider: { max: 100, windowSeconds: 10 },
	},
	other: {
		binding: 'AUTH_REQUESTS',
		outer: authRequestsLimit,
		provider: { max: 100, windowSeconds: 10 },
	},
} as const satisfies Readonly<Record<SignInRequestClass, RequestLimitPolicy>>;

/**
 * What the handler already decided about this request that changes its class. A request that is
 * not for an offered staging verification entry is ordinary traffic, so its path leaves no
 * separate bucket to observe.
 */
export interface SignInRouteOffering {
	/** This request is for the offered entry, on the configured staging issuer's origin. */
	readonly stagingVerificationEntry: boolean;
	readonly contributedPage?: boolean;
}

export function classifySignInRequest(
	pathname: string,
	offering: SignInRouteOffering = { stagingVerificationEntry: false },
): SignInRequestClass {
	if (pathname === '/api/fleet/signed-in-route-context' || offering.contributedPage === true)
		return 'service-page';
	if (offering.stagingVerificationEntry && pathname === stagingVerificationOwnerSessionPath)
		return 'staging-verification-entry';
	// A session-gated read of the caller's own passkey records: nothing in it can be guessed, so it
	// must not spend the sign-in attempts budget. Every passkey ceremony and write stays below.
	if (pathname === '/api/auth/passkey/list-user-passkeys') return 'other';
	if (pathname === connectorOAuthCallbackPath) return 'callback-passkey';
	if (pathname.startsWith('/api/auth/callback/') || pathname.startsWith('/api/auth/passkey/'))
		return 'callback-passkey';
	if (pathname.startsWith('/api/auth/sign-in/') || pathname.startsWith('/api/auth/sign-up/'))
		return 'sign-in';
	if (
		pathname === '/api/auth/two-factor/verify-totp' ||
		pathname === '/api/auth/two-factor/verify-backup-code'
	)
		return 'second-factor-code';
	if (
		pathname === '/api/auth/cli-device/lookup' ||
		pathname === '/device' ||
		pathname === '/api/auth/device' ||
		pathname === '/api/auth/device/verify'
	)
		return 'device-code-entry';
	if (
		pathname === '/api/auth/cli-device/approve' ||
		pathname === '/api/auth/cli-device/deny' ||
		pathname === '/api/auth/device/approve' ||
		pathname === '/api/auth/device/deny' ||
		pathname === '/api/auth/machine-login/approve' ||
		pathname === '/api/auth/machine-login/deny'
	)
		return 'device-decision';
	if (pathname === '/api/auth/device/code') return 'device-code-request';
	if (pathname === '/api/auth/oauth2/token') return 'oauth-token';
	if (matchMcpSessionMintPath(pathname) !== null) return 'mcp-session-token-ingress';
	if (matchMcpPortalMintPath(pathname) !== null) return 'person-link-token';
	if (matchPersonLinkTokenPath(pathname) !== null) return 'person-link-token';
	if (
		['/sign-in', '/owner-ready', '/organization-admin', '/api/auth/owner/bootstrap'].includes(
			pathname,
		)
	)
		return 'service-page';
	return 'other';
}

const requestLimitAddressSchema = z.string().min(1).brand<'RequestLimitAddress'>();
export type RequestLimitAddress = z.infer<typeof requestLimitAddressSchema>;

/** Host ingress has already validated and normalized this trusted key. */
export function requestLimitAddressKey(value: string | null): RequestLimitAddress {
	return requestLimitAddressSchema.parse(value?.trim() || 'no-trusted-address');
}

export type RequestLimitResult =
	| { readonly kind: 'allowed' }
	| { readonly kind: 'limited'; readonly retryAfterSeconds: number }
	| { readonly kind: 'unavailable' };
export interface SignInRequestLimiter {
	readonly allow: (request: {
		readonly requestClass: SignInRequestClass;
		readonly address: RequestLimitAddress;
	}) => Promise<RequestLimitResult>;
}
