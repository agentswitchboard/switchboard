/** The cookie-bound organization reads that take a JSON body naming one email. */
const organizationJsonReadPaths = new Set([
	'/api/auth/organization/person-membership',
	'/api/auth/organization/workspace-member-candidate',
]);

/** Normalize transport errors before Better Auth can echo a supplied request field. */
export async function organizationRequestErrorResponse(request: Request): Promise<Response | null> {
	if (request.method !== 'POST' || !organizationJsonReadPaths.has(new URL(request.url).pathname))
		return null;
	try {
		if (!/^application\/json(?:\s*;|$)/iu.test(request.headers.get('content-type') ?? ''))
			throw new Error('Invalid content type');
		await request.clone().json();
		return null;
	} catch {
		return Response.json(
			{ error: 'invalid-request' },
			{ status: 400, headers: { 'cache-control': 'no-store' } },
		);
	}
}

/** Hook failures happen before an endpoint can publish its closed reply. */
export function organizationReadResponse(request: Request, response: Response): Response {
	const path = new URL(request.url).pathname;
	if (
		![
			'self-context',
			'person-membership',
			'workspace-member-candidate',
			'people-list',
			'people',
		].some((route) => path === `/api/auth/organization/${route}`)
	)
		return response;
	const headers = new Headers(response.headers);
	headers.set('cache-control', 'no-store');
	if (response.status === 503) {
		headers.delete('content-length');
		return Response.json({ kind: 'unavailable' }, { status: 503, headers });
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}
