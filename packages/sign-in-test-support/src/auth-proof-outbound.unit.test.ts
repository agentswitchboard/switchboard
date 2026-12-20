import { expect, it, vi } from 'vitest';

import { fetchAuthProofOutbound } from '#sign-in-test-support/test-fixtures/auth-proof-outbound';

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
