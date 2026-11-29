/**
 * The most bytes a person-link mint body may carry. The only body either mint takes is
 * `{}` or `{"previousAttempt":"not-opened"}`, so 1 KiB is generous. Hosts that buffer a request
 * before the shared handler (Node's listener) bound a mint body by this too.
 */
export const personLinkMintBodyLimitBytes = 1024;

/** One mint body, read within the limit: its JSON, or why there is none to decide on. */
export type PersonLinkMintBody =
	| { readonly kind: 'json'; readonly value: unknown }
	/** Empty, not JSON, or a declared length that is not a number. */
	| { readonly kind: 'not-json' }
	/** Declared or streamed past the limit; reading stopped there. */
	| { readonly kind: 'too-large' };

/**
 * Reads a mint request's body without ever holding more than the limit: a declared
 * `Content-Length` past it is refused before any byte is read, and a streamed body is cancelled
 * at the first chunk that crosses it. A stream that fails while read is client input that never
 * arrived, so it is `not-json`.
 */
export async function readPersonLinkMintBody(request: Request): Promise<PersonLinkMintBody> {
	const declared = request.headers.get('content-length');
	if (declared !== null) {
		if (!/^\d+$/u.test(declared)) return { kind: 'not-json' };
		if (Number(declared) > personLinkMintBodyLimitBytes) return { kind: 'too-large' };
	}
	if (request.body === null) return { kind: 'not-json' };
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let received = 0;
	try {
		for (;;) {
			// oxlint-disable-next-line no-await-in-loop -- one stream is read chunk by chunk, in order.
			const chunk = await reader.read();
			if (chunk.done) break;
			received += chunk.value.byteLength;
			if (received > personLinkMintBodyLimitBytes) break;
			chunks.push(chunk.value);
		}
	} catch {
		return { kind: 'not-json' };
	}
	if (received > personLinkMintBodyLimitBytes) {
		await reader.cancel().catch((): void => undefined);
		return { kind: 'too-large' };
	}
	const bytes = new Uint8Array(received);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		// Decoded as `Request.text()` does: UTF-8, any invalid sequence replaced, which no key or
		// value of the strict request schema can then match.
		const value: unknown = JSON.parse(await new Response(bytes).text());
		return { kind: 'json', value };
	} catch {
		return { kind: 'not-json' };
	}
}
