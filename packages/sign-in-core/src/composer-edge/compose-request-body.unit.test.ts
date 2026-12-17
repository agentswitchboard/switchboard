import { describe, expect, it, vi } from 'vitest';

import { readComposeRequestBody } from './compose-request-body';

function composeRequest(body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>): Request {
	const init = { method: 'POST', body, duplex: 'half' } as const;
	return new Request('https://auth.example.invalid/api/ui/compose', init);
}

describe('compose request UTF-8 decoding', () => {
	it('preserves one to four byte scalars split across chunks and output batches', async () => {
		const prompt = 'a'.repeat(4094) + 'é⌘🔐\u0080\u07ff\u0800\ud7ff\ue000\uffff\u{10000}\u{10ffff}';
		const bytes = new TextEncoder().encode(JSON.stringify(prompt));
		const body = new ReadableStream<Uint8Array>({
			start(controller): void {
				controller.enqueue(bytes.subarray(0, 4095));
				for (const byte of bytes.subarray(4095)) controller.enqueue(Uint8Array.of(byte));
				controller.close();
			},
		});

		expect(await readComposeRequestBody(composeRequest(body))).toEqual({ ok: true, body: prompt });
	});

	it('accepts exactly 64 KiB and consumes only the initial UTF-8 signature', async () => {
		const prompt = '\ufeff' + 'x'.repeat(65_536 - 8);
		const bytes = new TextEncoder().encode('\ufeff' + JSON.stringify(prompt));
		expect(bytes.byteLength).toBe(65_536);
		expect(await readComposeRequestBody(composeRequest(bytes))).toEqual({ ok: true, body: prompt });
	});

	it.each([
		['lone continuation', [0x80]],
		['overlong two-byte', [0xc0, 0xaf]],
		['overlong three-byte', [0xe0, 0x9f, 0xbf]],
		['overlong four-byte', [0xf0, 0x8f, 0xbf, 0xbf]],
		['surrogate', [0xed, 0xa0, 0x80]],
		['above U+10FFFF', [0xf4, 0x90, 0x80, 0x80]],
		['invalid leading byte', [0xf5, 0x80, 0x80, 0x80]],
		['invalid continuation', [0xe2, 0x41, 0x80]],
		['truncated multi-byte sequence', [0xf0, 0x9f, 0x94]],
	] as const)('rejects %s in a JSON string', async (_, invalidBytes) => {
		const request = composeRequest(Uint8Array.of(0x22, ...invalidBytes, 0x22));
		expect(await readComposeRequestBody(request)).toMatchObject({
			ok: false,
			status: 400,
			code: 'invalid-json',
		});
	});

	it('cancels at the byte limit before decoding even if the first chunk is malformed', async () => {
		const cancel = vi.fn();
		const body = new ReadableStream<Uint8Array>({
			start(controller): void {
				controller.enqueue(Uint8Array.of(0x80));
				controller.enqueue(new Uint8Array(65_536));
			},
			cancel,
		});
		expect(await readComposeRequestBody(composeRequest(body))).toMatchObject({
			ok: false,
			status: 413,
			code: 'payload-too-large',
		});
		expect(cancel).toHaveBeenCalledOnce();
	});
});
