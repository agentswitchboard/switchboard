import { IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { Socket } from 'node:net';
import { PassThrough } from 'node:stream';

import { expect, it, vi } from 'vitest';

import { pinnedHttpsOutboundFetch } from '#node-host/mcp-portal-server/node-pinned-outbound-fetch';

const request = vi.hoisted(() =>
	vi.fn<
		(options: RequestOptions, onResponse: (incoming: IncomingMessage) => void) => PassThrough
	>(),
);
vi.mock('node:https', () => ({ request }));

const target = 'https://issuer.example.invalid/metadata';

function fetchMetadata(url: string, resolvedAddresses: readonly string[]): Promise<Response> {
	return pinnedHttpsOutboundFetch(url, {
		method: 'GET',
		headers: { accept: 'application/json' },
		redirect: 'manual',
		signal: new AbortController().signal,
		resolvedAddresses,
	});
}

function receiveResponse(
	status: number | undefined,
	headers: Record<string, string> = {},
): { incoming: IncomingMessage; response: Promise<Response> } {
	const incoming = new IncomingMessage(new Socket());
	incoming.statusCode = status;
	incoming.headers = headers;
	const outgoing = new PassThrough();
	request.mockImplementationOnce((_options, onResponse) => outgoing.once('response', onResponse));
	const response = fetchMetadata(target, ['93.184.216.34']);
	// Deliver after the Promise executor returns so a throw in the callback escapes the test.
	outgoing.emit('response', incoming);
	return { incoming, response };
}

it.each([199, 600, 999, 200.5, undefined])(
	'rejects invalid upstream status %s and destroys the stream',
	async (status) => {
		const { incoming, response } = receiveResponse(status);
		await expect(response).rejects.toThrow(`Invalid upstream HTTP status: ${String(status)}`);
		expect(incoming.destroyed).toBe(true);
	},
);

it('rejects invalid upstream headers and destroys the stream', async () => {
	const { incoming, response } = receiveResponse(200, { 'x-invalid': 'first\nsecond' });
	await expect(response).rejects.toThrow(TypeError);
	expect(incoming.destroyed).toBe(true);
});

it.each([204, 205, 304])('drains status %s without exposing a body', async (status) => {
	const { incoming, response } = receiveResponse(status);
	const result = await response;
	expect(result.status).toBe(status);
	expect(result.body).toBeNull();
	expect(incoming.readableFlowing).toBe(true);
	incoming.push(null);
});

it('streams a 200 response and pauses at zero and negative queue capacity', async () => {
	const { incoming, response } = receiveResponse(200, { 'content-type': 'application/json' });
	const result = await response;
	expect(result.status).toBe(200);
	expect(result.headers.get('content-type')).toBe('application/json');
	incoming.emit('data', Buffer.from('{"ok":'));
	expect(incoming.isPaused()).toBe(true);
	// Force another delivery before the consumer reads the queued chunk.
	incoming.resume();
	incoming.emit('data', Buffer.from('true}'));
	expect(incoming.isPaused()).toBe(true);
	incoming.push(null);
	expect(await result.text()).toBe('{"ok":true}');
});

it('returns a 302 and its location without following the redirect', async () => {
	const location = 'https://other.example.invalid/';
	const { incoming, response } = receiveResponse(302, { location });
	incoming.push(null);
	const result = await response;
	expect(result.status).toBe(302);
	expect(result.headers.get('location')).toBe(location);
	expect(await result.text()).toBe('');
});

it.each([
	['http://issuer.example.invalid/', ['93.184.216.34']],
	[target, []],
] as const)('refuses %s with addresses %j', async (url, addresses) => {
	await expect(fetchMetadata(url, addresses)).rejects.toThrow(
		'pinned outbound fetch needs an https URL and a checked address',
	);
});
