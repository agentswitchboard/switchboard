import { expect, it } from 'vitest';

import { createNodeRequestObserver } from '#sign-in-host-node/node-request-observability';

const origin = 'https://auth.example.invalid';

it('skips assets and times the first two documents without folding session cookies', async () => {
	let time = 10;
	const observe = createNodeRequestObserver(() => time);
	const asset = new Response('script');
	expect(observe(new Request(origin + '/assets/app.js')).finish(asset)).toBe(asset);
	expect(asset.headers.has('server-timing')).toBe(false);
	const cookies = ['first=one; Expires=Wed, 21 Oct 2037 07:28:00 GMT', 'second=two; HttpOnly'];
	const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
	for (const value of cookies) headers.append('set-cookie', value);
	const request = new Request(origin + '/approvals');
	const first = observe(request);
	time += 12.25;
	const response = first.finish(new Response('body', { headers }));
	expect(response.headers.get('server-timing')).toBe(
		'cold;desc="1", setup;dur=0.0, handler;dur=12.3, total;dur=12.3',
	);
	expect(response.headers.getSetCookie()).toEqual(cookies);
	expect(await response.text()).toBe('body');
	const second = observe(request).finish(new Response(null, { headers }));
	expect(second.headers.get('server-timing')).toContain('cold;desc="0"');
});

it.each([
	'/ws/web-token',
	'/api/fleet/organizations/019f0000-0000-7000-8000-00000000d242/ws/web-token',
])('times JSON web-token responses on %s', (path) => {
	const observe = createNodeRequestObserver(() => 0);
	const request = new Request(origin + path + '?private', { method: 'POST' });
	const response = observe(request).finish(Response.json({}));
	expect(response.headers.get('server-timing')).toBe(
		'cold;desc="1", setup;dur=0.0, handler;dur=0.0, total;dur=0.0',
	);
});

it('warms on ordinary JSON requests without adding timing headers', () => {
	const observe = createNodeRequestObserver(() => 0);
	const response = Response.json({});
	expect(observe(new Request(origin + '/api/auth/get-session')).finish(response)).toBe(response);
	expect(response.headers.has('server-timing')).toBe(false);
	const next = observe(new Request(origin + '/ws/web-token')).finish(Response.json({}));
	expect(next.headers.get('server-timing')).toContain('cold;desc="0"');
});
