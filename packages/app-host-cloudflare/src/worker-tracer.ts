import {
	runSignInTracedOperation,
	appendServerTimingHeader,
	scrubSignInSpanRoute,
	type SignInSpanAttributes,
	type SignInTracer,
} from '@agent-collaboration/sign-in-core';
import { tracing } from 'cloudflare:workers';

const tracedHttpMethods: ReadonlySet<string> = new Set([
	'CONNECT',
	'DELETE',
	'GET',
	'HEAD',
	'OPTIONS',
	'PATCH',
	'POST',
	'PUT',
	'TRACE',
]);

export function scrubWorkerMethod(method: string): string {
	return tracedHttpMethods.has(method) ? method : '_OTHER';
}

export const appWorkerTracer: SignInTracer = {
	withSpan<TResult>(
		name: string,
		attributes: SignInSpanAttributes,
		run: () => Promise<TResult>,
	): Promise<TResult> {
		return runSignInTracedOperation(run, (runOnce) => {
			if (typeof tracing?.enterSpan !== 'function') return runOnce();
			return tracing.enterSpan(name, (span) => {
				const route = attributes['url.route'];
				if (typeof route === 'string') span.setAttribute('url.route', scrubSignInSpanRoute(route));
				const method = attributes['http.request.method'];
				if (typeof method === 'string')
					span.setAttribute('http.request.method', scrubWorkerMethod(method));
				return runOnce();
			});
		});
	},
};

export function createAppRequestObserver() {
	let warmed = false;
	return (request: Request, now: () => number) => {
		const start = now();
		const pathname = new URL(request.url).pathname;
		const asset = pathname.startsWith('/assets/');
		const cold = !warmed;
		if (!asset) warmed = true;
		const route = scrubSignInSpanRoute(pathname);
		const method = scrubWorkerMethod(request.method);
		let bffMs = 0;
		let renderMs = 0;
		return {
			async measure<TResult>(
				operation:
					| 'readSignedInRouteContext'
					| 'mintPersonLinkWebToken'
					| 'renderSignedInAppContext',
				run: () => Promise<TResult>,
			): Promise<TResult> {
				const before = now();
				try {
					return await appWorkerTracer.withSpan(
						'app.' + operation,
						{ 'url.route': route, 'http.request.method': method },
						run,
					);
				} finally {
					const duration = now() - before;
					if (operation === 'renderSignedInAppContext') renderMs += duration;
					else bffMs += duration;
				}
			},
			finish(response: Response): Response {
				if (asset) return response;
				const totalMs = now() - start;
				if (cold || totalMs >= 250 || response.status >= 500) {
					try {
						console.log(
							JSON.stringify({
								kind: 'worker-request-timing',
								worker: 'app-host-cloudflare',
								route,
								method,
								status: response.status,
								cold,
								bffMs,
								renderMs,
								totalMs,
							}),
						);
					} catch {
						// Logging must not turn a successful operation into a failure.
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
					{ name: 'bff', durMs: bffMs },
					{ name: 'render', durMs: renderMs },
					{ name: 'total', durMs: totalMs },
				]);
			},
		};
	};
}
