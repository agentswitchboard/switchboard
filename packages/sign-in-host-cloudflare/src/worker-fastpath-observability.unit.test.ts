import { createSignInHttpHandler } from '@agent-collaboration/sign-in-core/better-auth';
import { expect, it, vi, afterEach } from 'vitest';

import worker from '#sign-in-host-cloudflare/index';
import {
	createWorkerRequestObserver,
	markSignInIsolateWarmed,
} from '#sign-in-host-cloudflare/worker-request-observability';

import {
	interFontPath,
	signInStylesheetPath,
	signInPagesIslandPath,
} from '../../sign-in-core/__generated__/sign-in-page-assets.js';

vi.mock('cloudflare:workers', () => ({
	WorkerEntrypoint: class {
		readonly env = undefined;
	},
	tracing: undefined,
}));
vi.mock(import('@agent-collaboration/sign-in-core/better-auth'), async (original) => ({
	...(await original()),
	createSignInHttpHandler: vi.fn(),
}));
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
const origin = 'https://auth.example.invalid';
it.each([
	[interFontPath, 'font/woff2'],
	[signInStylesheetPath, 'text/css; charset=utf-8'],
	[signInPagesIslandPath, 'text/javascript; charset=utf-8'],
] as const)('serves %s before any configuration or handler access', async (path, type) => {
	const unexpected = vi.fn((): never => {
		throw new Error('Unexpected binding access');
	});
	const bindings: AuthWorkerEnv = {
		get DB(): never {
			return unexpected();
		},
		get CENTRAL(): never {
			return unexpected();
		},
		get SIGN_IN_CONFIGURATION(): never {
			return unexpected();
		},
		SIGN_IN_ATTEMPTS: { limit: unexpected },
		AUTH_REQUESTS: { limit: unexpected },
		PERSON_LINK_TOKENS: { limit: unexpected },
		SIGN_IN_DB_IDENTITY: '',
		GOOGLE_CLIENT_ID: '',
		GITHUB_CLIENT_ID: '',
		TURNSTILE_SECRET_KEY: '',
		AUTH_SECRET: '',
		GOOGLE_CLIENT_SECRET: '',
		GITHUB_CLIENT_SECRET: '',
		SIGN_IN_KEY_WRAP_KEKS: '',
	};
	const log = vi.spyOn(console, 'log');
	const response = await worker.fetch(new Request(origin + path), bindings, {
		waitUntil: unexpected,
	});
	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toBe(type);
	expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
	expect(response.headers.get('x-content-type-options')).toBe('nosniff');
	expect(response.headers.has('server-timing')).toBe(false);
	expect(unexpected).not.toHaveBeenCalled();
	expect(createSignInHttpHandler).not.toHaveBeenCalled();
	expect(log).not.toHaveBeenCalled();
	const cached = new Response('cached bytes', { headers: { 'content-type': type } });
	const match = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(cached);
	const put = vi.fn(async (_key: Request, copy: Response) => copy.arrayBuffer());
	vi.stubGlobal('caches', { default: { match, put } });
	const writes: Promise<unknown>[] = [];
	const context = {
		waitUntil: (work: Promise<unknown>): void => {
			writes.push(work);
		},
	};
	const head = await worker.fetch(
		new Request(origin + path, { method: 'HEAD' }),
		bindings,
		context,
	);
	expect(head.body).toBeNull();
	expect(writes).toHaveLength(1);
	expect(await writes[0]).toEqual(await response.arrayBuffer());
	const hit = await worker.fetch(new Request(origin + path), bindings, context);
	expect(await hit.text()).toBe('cached bytes');
	expect(put).toHaveBeenCalledOnce();
	expect(match).toHaveBeenCalledTimes(2);
	expect(unexpected).not.toHaveBeenCalled();
});
it('counts the first non-asset once and emits only templated cold, slow and failed summaries', () => {
	let time = 0;
	const observe = createWorkerRequestObserver(() => time, { warmed: false });
	const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
	function finish(path: string, elapsed: number, status = 200): Response {
		const timer = observe(
			new Request(origin + path + '?token=private', {
				method: 'CUSTOM',
				headers: { cookie: 'private' },
			}),
		);
		time += 4;
		timer.handlerReady();
		time += elapsed - 4;
		const headers = new Headers({ 'content-type': 'text/html' });
		headers.append('set-cookie', 'a=1');
		headers.append('set-cookie', 'b=2');
		return timer.finish(new Response(null, { headers, status }));
	}
	expect(finish('/assets/missing', 500, 503).headers.has('server-timing')).toBe(false);
	const cold = finish('/approvals', 22);
	expect(cold.headers.get('server-timing')).toBe(
		'cold;desc="1", setup;dur=4.0, handler;dur=18.0, total;dur=22.0',
	);
	expect(cold.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
	expect(log).toHaveBeenCalledOnce();
	expect(log).toHaveBeenCalledWith(
		JSON.stringify({
			kind: 'worker-request-timing',
			worker: 'sign-in-host-cloudflare',
			route: '/approvals',
			method: '_OTHER',
			status: 200,
			cold: true,
			setupMs: 4,
			handlerMs: 18,
			totalMs: 22,
		}),
	);
	log.mockClear();
	expect(finish('/me', 249).headers.get('server-timing')).toContain('cold;desc="0"');
	expect(log).not.toHaveBeenCalled();
	const path = '/api/fleet/organizations/019f0000-0000-7000-8000-00000000d242/ws/web-token';
	expect(finish(path, 250).headers.get('server-timing')).not.toMatch(/019f|private/u);
	expect(log).toHaveBeenCalledOnce();
	finish('/unknown/private', 10, 500);
	expect(log).toHaveBeenCalledTimes(2);
	expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|CUSTOM|019f|example.invalid/u);
	log.mockImplementation(() => {
		throw new Error('logging offline');
	});
	expect(
		observe(new Request(origin + path))
			.finish(Response.json({}, { status: 503 }))
			.headers.has('server-timing'),
	).toBe(true);
});

it('reports a warm fetch when an AuthBff RPC warmed the same isolate first', () => {
	const observe = createWorkerRequestObserver(() => 0);
	markSignInIsolateWarmed();
	const request = observe(new Request(origin + '/approvals'));
	const response = request.finish(new Response(null, { headers: { 'content-type': 'text/html' } }));
	expect(response.headers.get('server-timing')).toContain('cold;desc="0"');
});
