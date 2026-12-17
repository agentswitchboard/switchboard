import { checkJsonObjectKeysAndDepth } from '@agent-collaboration/switchboard-genui';

const MAX_COMPOSE_REQUEST_BYTES = 65_536;
const MAX_COMPOSE_REQUEST_JSON_DEPTH = 32;

type ComposeBodyResult =
	| { readonly ok: true; readonly body: unknown }
	| {
			readonly ok: false;
			readonly status: 413;
			readonly code: 'payload-too-large';
			readonly message: string;
	  }
	| {
			readonly ok: false;
			readonly status: 400;
			readonly code: 'invalid-json';
			readonly message: string;
	  };

const tooLarge = {
	ok: false,
	status: 413,
	code: 'payload-too-large',
	message: 'Request body exceeds the 64 KiB limit.',
} as const;
const invalidJson = {
	ok: false,
	status: 400,
	code: 'invalid-json',
	message: 'Request body must be valid JSON.',
} as const;

/** Decode RFC 3629 scalars without replacement characters or an ambient decoder. */
function decodeStrictUtf8(bytes: Uint8Array): string | null {
	const batch: number[] = [];
	let text = '';
	// Match the proxy's UTF-8 decoder by consuming a leading byte order mark once.
	let offset = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
	while (offset < bytes.length) {
		const lead = bytes[offset++];
		if (lead === undefined) return null;
		let codePoint = lead;
		if (lead >= 0x80) {
			if (lead < 0xc2 || lead > 0xf4) return null;
			const width = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
			codePoint = lead & (0x7f >> width);
			for (let index = 1; index < width; index += 1) {
				const next = bytes[offset++];
				if (next === undefined || next < 0x80 || next > 0xbf) return null;
				codePoint = (codePoint << 6) | (next & 0x3f);
			}
			// Require the shortest encoding and exclude surrogates and out-of-range scalars.
			if (
				(width === 3 && codePoint < 0x800) ||
				(width === 4 && codePoint < 0x10000) ||
				(codePoint >= 0xd800 && codePoint <= 0xdfff) ||
				codePoint > 0x10ffff
			)
				return null;
		}
		batch.push(codePoint);
		if (batch.length === 4096) {
			text += String.fromCodePoint(...batch);
			batch.length = 0;
		}
	}
	return text + String.fromCodePoint(...batch);
}

export async function readComposeRequestBody(request: Request): Promise<ComposeBodyResult> {
	const length = Number(request.headers.get('content-length'));
	if (Number.isInteger(length) && length > MAX_COMPOSE_REQUEST_BYTES) {
		void request.body?.cancel().catch(() => {});
		return tooLarge;
	}
	if (request.body === null) return invalidJson;

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	const readNext = async (): Promise<ComposeBodyResult> => {
		const chunk = await reader.read();
		if (!chunk.done) {
			bytes += chunk.value.byteLength;
			if (bytes > MAX_COMPOSE_REQUEST_BYTES) {
				void reader.cancel().catch(() => {});
				return tooLarge;
			}
			if (chunk.value.byteLength > 0) chunks.push(chunk.value);
			return readNext();
		}

		const payload = new Uint8Array(bytes);
		let offset = 0;
		for (const part of chunks) {
			payload.set(part, offset);
			offset += part.byteLength;
		}
		const text = decodeStrictUtf8(payload);
		if (text === null) return invalidJson;
		const check = checkJsonObjectKeysAndDepth(text, MAX_COMPOSE_REQUEST_JSON_DEPTH);
		if (!check.ok) {
			switch (check.reason) {
				case 'depth-exceeded':
					return { ...invalidJson, message: 'Request JSON nesting limit exceeded.' };
				case 'duplicate-key':
					return { ...invalidJson, message: 'Request JSON must not contain duplicate keys.' };
				case 'malformed-json':
					return invalidJson;
			}
		}
		return { ok: true, body: JSON.parse(text) };
	};
	try {
		return await readNext();
	} catch {
		void reader.cancel().catch(() => {});
		return invalidJson;
	} finally {
		reader.releaseLock();
	}
}
