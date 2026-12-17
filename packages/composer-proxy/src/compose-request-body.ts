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

export async function readComposeRequestBody(request: Request): Promise<ComposeBodyResult> {
	const length = Number(request.headers.get('content-length'));
	if (Number.isInteger(length) && length > MAX_COMPOSE_REQUEST_BYTES) {
		void request.body?.cancel().catch(() => {});
		return tooLarge;
	}
	if (request.body === null) return invalidJson;

	const reader = request.body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let bytes = 0;
	let text = '';
	const readNext = async (): Promise<ComposeBodyResult> => {
		const chunk = await reader.read();
		if (!chunk.done) {
			bytes += chunk.value.byteLength;
			if (bytes > MAX_COMPOSE_REQUEST_BYTES) {
				void reader.cancel().catch(() => {});
				return tooLarge;
			}
			text += decoder.decode(chunk.value, { stream: true });
			return readNext();
		}

		text += decoder.decode();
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
