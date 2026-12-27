/** One member of the tool's input: a string's own text, or any other value's JSON as it was sent. */
export interface ToolInputMember {
	readonly name: string;
	readonly value:
		| { readonly kind: 'string'; readonly text: string }
		| { readonly kind: 'json'; readonly raw: string };
}

export type ToolInputContent =
	| { readonly kind: 'members'; readonly members: readonly ToolInputMember[] }
	/** Not an object with members, or not JSON: the text itself is all there is to show. */
	| { readonly kind: 'raw'; readonly text: string };

const leadingNames: ReadonlySet<string> = new Set(['command', 'CommandLine']);

function skipWhitespace(json: string, from: number): number {
	let index = from;
	while (' \t\n\r'.includes(json.charAt(index)) && index < json.length) index += 1;
	return index;
}

/** The index after the string that opens at `from`. */
function endOfString(json: string, from: number): number {
	let index = from + 1;
	while (json[index] !== '"') index += json[index] === '\\' ? 2 : 1;
	return index + 1;
}

/** The index after the value that starts at `from`, before any space that follows it. */
function endOfValue(json: string, from: number): number {
	if (json[from] === '"') return endOfString(json, from);
	let depth = 0;
	let index = from;
	while (index < json.length) {
		const character = json.charAt(index);
		if (character === '"') {
			index = endOfString(json, index);
			continue;
		}
		if (depth === 0 && ',}] \t\n\r'.includes(character)) return index;
		if (character === '{' || character === '[') depth += 1;
		if (character === '}' || character === ']') {
			depth -= 1;
			if (depth === 0) return index + 1;
		}
		index += 1;
	}
	return index;
}

function decodeString(source: string): string {
	const decoded: unknown = JSON.parse(source);
	return typeof decoded === 'string' ? decoded : source;
}

function isJson(text: string): boolean {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
}

/**
 * Reads the members of a tool's input from its JSON text.
 *
 * Only the text is what the agent sent. A parsed object is not: it rounds `9007199254740993`, turns
 * `1.0` into `1`, moves names like `10` to the front, keeps one of two equal names and treats
 * `__proto__` specially. So `JSON.parse` checks the text and decodes strings, and this scan takes
 * every name and value from the source, in its order. A command stands first.
 */
export function readToolInput(json: string): ToolInputContent {
	const start = skipWhitespace(json, 0);
	if (json[start] !== '{' || !isJson(json)) return { kind: 'raw', text: json };
	const leading: ToolInputMember[] = [];
	const others: ToolInputMember[] = [];
	let index = skipWhitespace(json, start + 1);
	while (json[index] === '"') {
		const nameEnd = endOfString(json, index);
		const name = decodeString(json.slice(index, nameEnd));
		const valueStart = skipWhitespace(json, skipWhitespace(json, nameEnd) + 1);
		const valueEnd = endOfValue(json, valueStart);
		const raw = json.slice(valueStart, valueEnd);
		(leadingNames.has(name) ? leading : others).push({
			name,
			value: raw.startsWith('"')
				? { kind: 'string', text: decodeString(raw) }
				: { kind: 'json', raw },
		});
		index = skipWhitespace(json, valueEnd);
		if (json[index] === ',') index = skipWhitespace(json, index + 1);
	}
	const members = [...leading, ...others];
	return members.length === 0 ? { kind: 'raw', text: json } : { kind: 'members', members };
}
