import { appendServerTimingHeader, scrubSignInSpanRoute } from '@agent-collaboration/sign-in-core';

interface NodeRequestObservation {
	finish(response: Response): Response;
}

export function createNodeRequestObserver(
	now: () => number = () => performance.now(),
): (request: Request) => NodeRequestObservation {
	let warmed = false;
	return (request) => {
		const pathname = new URL(request.url).pathname;
		if (pathname.startsWith('/assets/')) return { finish: (response) => response };
		const cold = !warmed;
		warmed = true;
		const route = scrubSignInSpanRoute(pathname);
		const start = now();
		return {
			finish(response: Response): Response {
				if (
					!response.headers.get('content-type')?.startsWith('text/html') &&
					route !== '/ws/web-token' &&
					route !== '/api/fleet/organizations/:id/ws/web-token'
				)
					return response;
				const totalMs = now() - start;
				// Node builds the handler once before listening, outside request time.
				return appendServerTimingHeader(response, [
					{ name: 'cold', desc: cold ? '1' : '0' },
					{ name: 'setup', durMs: 0 },
					{ name: 'handler', durMs: totalMs },
					{ name: 'total', durMs: totalMs },
				]);
			},
		};
	};
}
