export const DEFAULT_MAX_JSON_NESTING_DEPTH = 32;

export type JsonKeyDepthCheckResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: 'duplicate-key'; readonly key: string }
	| { readonly ok: false; readonly reason: 'depth-exceeded'; readonly maxDepth: number }
	| { readonly ok: false; readonly reason: 'malformed-json'; readonly message: string };

interface ObjectFrame {
	readonly kind: 'object';
	readonly keys: Set<string>;
	expectKeyOrEnd: boolean;
	expectColon: boolean;
	expectValue: boolean;
	expectCommaOrEnd: boolean;
}

interface ArrayFrame {
	readonly kind: 'array';
	expectValueOrEnd: boolean;
	expectCommaOrEnd: boolean;
}

type ContainerFrame = ObjectFrame | ArrayFrame;

function isJsonWhitespace(ch: string): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function readJsonStringEnd(input: string, startQuoteIndex: number): number {
	let idx = startQuoteIndex + 1;
	while (idx < input.length) {
		const ch = input[idx];
		if (ch === '\\') {
			idx += 2;
			continue;
		}
		if (ch === '"') {
			return idx;
		}
		idx += 1;
	}
	return -1;
}

function readJsonPrimitiveEnd(input: string, startIndex: number): number {
	let idx = startIndex;
	while (idx < input.length) {
		const ch = input[idx] ?? '';
		if (isJsonWhitespace(ch) || ch === ',' || ch === '}' || ch === ']') {
			break;
		}
		idx += 1;
	}
	return idx;
}

/**
 * Single-pass RFC 8259 structural guard that enforces a strict nesting depth cap
 * and rejects duplicate keys within any JSON object before `JSON.parse` collapses them.
 */
export function checkJsonObjectKeysAndDepth(
	rawJson: string,
	maxDepth: number = DEFAULT_MAX_JSON_NESTING_DEPTH,
): JsonKeyDepthCheckResult {
	const stack: ContainerFrame[] = [];
	let idx = 0;

	const markValueConsumed = (): void => {
		const top = stack.at(-1);
		if (top === undefined) return;
		if (top.kind === 'object') {
			top.expectValue = false;
			top.expectCommaOrEnd = true;
		} else {
			top.expectValueOrEnd = false;
			top.expectCommaOrEnd = true;
		}
	};

	while (idx < rawJson.length) {
		const ch = rawJson[idx] ?? '';
		if (isJsonWhitespace(ch)) {
			idx += 1;
			continue;
		}

		const top = stack.at(-1);

		if (top?.kind === 'object' && top.expectKeyOrEnd) {
			if (ch === '}') {
				stack.pop();
				markValueConsumed();
				idx += 1;
				continue;
			}
			if (ch !== '"') {
				return { ok: false, reason: 'malformed-json', message: 'Expected JSON object key.' };
			}
			const endQuote = readJsonStringEnd(rawJson, idx);
			if (endQuote === -1) {
				return { ok: false, reason: 'malformed-json', message: 'Unterminated JSON key string.' };
			}
			let decodedKey: unknown;
			try {
				decodedKey = JSON.parse(rawJson.slice(idx, endQuote + 1));
			} catch {
				return { ok: false, reason: 'malformed-json', message: 'Invalid JSON key escape.' };
			}
			if (typeof decodedKey !== 'string') {
				return { ok: false, reason: 'malformed-json', message: 'JSON object key must be string.' };
			}
			if (top.keys.has(decodedKey)) {
				return { ok: false, reason: 'duplicate-key', key: decodedKey };
			}
			top.keys.add(decodedKey);
			top.expectKeyOrEnd = false;
			top.expectColon = true;
			idx = endQuote + 1;
			continue;
		}

		if (top?.kind === 'object' && top.expectColon) {
			if (ch !== ':') {
				return { ok: false, reason: 'malformed-json', message: 'Expected ":" after object key.' };
			}
			top.expectColon = false;
			top.expectValue = true;
			idx += 1;
			continue;
		}

		if (top !== undefined && top.expectCommaOrEnd) {
			if (ch === ',') {
				top.expectCommaOrEnd = false;
				if (top.kind === 'object') {
					top.expectKeyOrEnd = true;
				} else {
					top.expectValueOrEnd = true;
				}
				idx += 1;
				continue;
			}
			if ((top.kind === 'object' && ch === '}') || (top.kind === 'array' && ch === ']')) {
				stack.pop();
				markValueConsumed();
				idx += 1;
				continue;
			}
			return {
				ok: false,
				reason: 'malformed-json',
				message: 'Expected "," or closing delimiter in JSON container.',
			};
		}

		if (top?.kind === 'array' && top.expectValueOrEnd && ch === ']') {
			stack.pop();
			markValueConsumed();
			idx += 1;
			continue;
		}

		// Reading a JSON value (root, object value, or array element)
		if (ch === '{') {
			if (stack.length + 1 > maxDepth) {
				return { ok: false, reason: 'depth-exceeded', maxDepth };
			}
			stack.push({
				kind: 'object',
				keys: new Set<string>(),
				expectKeyOrEnd: true,
				expectColon: false,
				expectValue: false,
				expectCommaOrEnd: false,
			});
			idx += 1;
			continue;
		}

		if (ch === '[') {
			if (stack.length + 1 > maxDepth) {
				return { ok: false, reason: 'depth-exceeded', maxDepth };
			}
			stack.push({
				kind: 'array',
				expectValueOrEnd: true,
				expectCommaOrEnd: false,
			});
			idx += 1;
			continue;
		}

		if (ch === '"') {
			const endQuote = readJsonStringEnd(rawJson, idx);
			if (endQuote === -1) {
				return { ok: false, reason: 'malformed-json', message: 'Unterminated JSON string.' };
			}
			markValueConsumed();
			idx = endQuote + 1;
			continue;
		}

		const primitiveEnd = readJsonPrimitiveEnd(rawJson, idx);
		if (primitiveEnd === idx) {
			return { ok: false, reason: 'malformed-json', message: 'Unexpected JSON token.' };
		}
		markValueConsumed();
		idx = primitiveEnd;
	}

	return { ok: true };
}
