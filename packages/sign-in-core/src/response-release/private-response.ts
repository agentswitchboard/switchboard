import { REFRESH_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS } from '#sign-in-core/machine-login/machine-token-policy';

/**
 * Headers for an answer private to its caller: no cache may keep or share it, and no browser may
 * sniff it as another type.
 */
export const privateResponseHeaders = {
	'cache-control': 'no-store',
	'x-content-type-options': 'nosniff',
} as const;

/** A token request this service could not finish: the caller keeps its credential and retries. */
export function tokenTemporarilyUnavailableResponse(): Response {
	return Response.json(
		{ error: 'temporarily_unavailable' },
		{
			status: 503,
			headers: {
				...privateResponseHeaders,
				'retry-after': String(REFRESH_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS),
			},
		},
	);
}

/** Sign-in's answer when it cannot serve a request at all: 503, private to its caller. */
export function signInUnavailableResponse(): Response {
	return Response.json(
		{ error: 'sign-in-unavailable' },
		{ status: 503, headers: privateResponseHeaders },
	);
}
