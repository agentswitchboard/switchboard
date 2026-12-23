import {
	runSignInTracedOperation,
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

export const workerSignInTracer: SignInTracer = {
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
