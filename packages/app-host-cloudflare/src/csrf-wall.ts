export function appMutationIsSameOrigin(request: Request, appOrigin: string): boolean {
	return (
		request.headers.get('origin') === appOrigin &&
		request.headers.get('sec-fetch-site') === 'same-origin' &&
		!request.headers.has('authorization')
	);
}
