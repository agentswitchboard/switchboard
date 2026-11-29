/**
 * Headers for an answer private to its caller: no cache may keep or share it, and no browser may
 * sniff it as another type.
 */
export const privateResponseHeaders = {
	'cache-control': 'no-store',
	'x-content-type-options': 'nosniff',
} as const;

/** Sign-in's answer when it cannot serve a request at all: 503, private to its caller. */
export function signInUnavailableResponse(): Response {
	return Response.json(
		{ error: 'sign-in-unavailable' },
		{ status: 503, headers: privateResponseHeaders },
	);
}
