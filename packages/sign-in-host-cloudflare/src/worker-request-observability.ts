import { appendServerTimingHeader, scrubSignInSpanRoute } from '@agent-collaboration/sign-in-core';

import { scrubWorkerMethod } from '#sign-in-host-cloudflare/worker-tracer';

export function createWorkerRequestObserver(now: () => number = () => performance.now()) {
	let warmed = false;
	return (request: Request) => {
		const pathname = new URL(request.url).pathname;
		const asset = pathname.startsWith('/assets/');
		const cold = !warmed;
		if (!asset) warmed = true;
		const start = now();
		let ready: number | undefined;
		const route = scrubSignInSpanRoute(pathname);
		return {
			route,
			handlerReady(): void {
				ready = now();
			},
			finish(response: Response): Response {
				if (asset) return response;
				const end = now();
				const totalMs = end - start;
				const setupMs = (ready ?? end) - start;
				const handlerMs = end - (ready ?? end);
				if (cold || totalMs >= 250 || response.status >= 500) {
					try {
						console.log(
							JSON.stringify({
								kind: 'worker-request-timing',
								worker: 'sign-in-host-cloudflare',
								route,
								method: scrubWorkerMethod(request.method),
								status: response.status,
								cold,
								setupMs,
								handlerMs,
								totalMs,
							}),
						);
					} catch {
						// Telemetry failures must leave the response intact.
					}
				}
				if (
					!response.headers.get('content-type')?.startsWith('text/html') &&
					route !== '/ws/web-token' &&
					route !== '/api/fleet/organizations/:id/ws/web-token'
				)
					return response;
				return appendServerTimingHeader(response, [
					{ name: 'cold', desc: cold ? '1' : '0' },
					{ name: 'setup', durMs: setupMs },
					{ name: 'handler', durMs: handlerMs },
					{ name: 'total', durMs: totalMs },
				]);
			},
		};
	};
}
