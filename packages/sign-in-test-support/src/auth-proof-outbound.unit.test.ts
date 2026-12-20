import { expect, it, vi } from 'vitest';

import {
	fetchAuthProofOutbound,
	forwardNodeAuthRequest,
} from '#sign-in-test-support/test-fixtures/auth-proof-outbound';

it.each(['content-length', 'transfer-encoding'])(
	'lets Node frame a forwarded POST without replaying %s',
	async (framing) => {
		const url = new URL('http://127.0.0.1/api/auth/sign-in/social');
		const body = new TextEncoder().encode(JSON.stringify({ provider: 'google', label: 'café' }));
		const applicationHeaders = {
			'content-type': 'application/json',
			origin: 'https://auth.example.invalid',
			'x-auth-proof-invocation': '019f0000-0000-7000-8000-000000000001',
			'x-auth-proof-client-address': '192.0.2.1',
		};
		const headers = {
			...applicationHeaders,
			[framing]: framing === 'content-length' ? String(body.byteLength) : 'chunked',
			connection: 'keep-alive',
			'keep-alive': 'timeout=5',
		};
		const send = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response(null, { status: 204 }));
		try {
			const response = await forwardNodeAuthRequest(url, {
				method: 'POST',
				headers,
				body,
				redirect: 'manual',
			});
			expect(response.status).toBe(204);
			expect(send).toHaveBeenCalledTimes(1);
			const [target, forwarded] = send.mock.calls[0] ?? [];
			expect(target).toEqual(url);
			expect(forwarded).toMatchObject({ method: 'POST', body, redirect: 'manual' });
			expect(Object.fromEntries(new Headers(forwarded?.headers))).toEqual(applicationHeaders);
			expect(headers).toHaveProperty(framing);
		} finally {
			send.mockRestore();
		}
	},
);

it('carries cancellation from the incoming proof request into native HTTP without a timer', async () => {
	const controller = new AbortController();
	const request = new Request('https://issuer.invalid/api/auth/jwks', {
		signal: controller.signal,
	});
	const aborted = Promise.withResolvers<unknown>();
	let forwardedSignal: AbortSignal | null | undefined;
	const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
		forwardedSignal = init?.signal;
		forwardedSignal?.addEventListener('abort', () => aborted.resolve(forwardedSignal?.reason), {
			once: true,
		});
		return Response.json({ keys: [] });
	});
	try {
		expect((await fetchAuthProofOutbound(request)).status).toBe(200);
		expect(forwardedSignal).toBe(request.signal);
		const reason = new DOMException('controlled proof abort', 'TimeoutError');
		controller.abort(reason);
		expect(await aborted.promise).toBe(reason);
	} finally {
		fetch.mockRestore();
	}
});

it('recomputes body framing while preserving application headers and the forwarded payload', async () => {
	const body = 'controlled verification body';
	const forward = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(new Response(null, { status: 204 }));
	try {
		const request = new Request('https://auth.example.invalid/verify', {
			method: 'POST',
			body,
			headers: { 'content-length': '28, 28', 'content-type': 'text/plain' },
		});
		await fetchAuthProofOutbound(request);
		const options = forward.mock.calls[0]?.[1];
		expect(options?.body).toBe(body);
		const headers = new Headers(options?.headers);
		expect(headers.get('content-type')).toBe('text/plain');
		expect(headers.has('content-length')).toBe(false);
	} finally {
		forward.mockRestore();
	}
});
