import { readToolInput, type ToolInputMember } from './tool-request-input';
import { visibleLiteralText } from './visible-literal-text';

const maxShownFields = 3;
const maxNameCharacters = 24;
const maxValueCharacters = 32;
const maxLiteralCharacters = 96;

/** One line about a call's arguments. It says what it leaves out, so it never passes for all. */
export interface PortalArgumentsSummary {
	readonly text: string;
	/** Fields that `text` does not show at all. */
	readonly omittedFields: number;
}

/** The first characters of a text, ending in `…` when some were left out. */
function shorten(text: string, maxCharacters: number): string {
	// A character is at most two code units, so this never splits the long text whole.
	const characters = Array.from(text.slice(0, 2 * maxCharacters + 2));
	return characters.length <= maxCharacters
		? text
		: `${characters.slice(0, maxCharacters - 1).join('')}…`;
}

/** Text on one line: line breaks and tabs are named too, since a single line would hide them. */
function onOneLine(text: string): string {
	return visibleLiteralText(text).replaceAll('\n', '<U+000A>').replaceAll('\t', '<U+0009>');
}

/** A plain name stands bare. Any other is quoted, so it cannot pass for several fields. */
function fieldName(name: string): string {
	const shown = shorten(name, maxNameCharacters);
	return /^[\w.$-]+$/u.test(name) ? shown : JSON.stringify(shown);
}

function fieldValue(value: ToolInputMember['value']): string {
	return value.kind === 'string'
		? JSON.stringify(shorten(value.text, maxValueCharacters))
		: shorten(value.raw, maxValueCharacters);
}

/**
 * The folded view of a call's arguments: the first fields of its JSON, with long names and values
 * marked `…`. The card's own JSON text is never made from this.
 */
export function summarizePortalArguments(rawJson: string): PortalArgumentsSummary {
	const content = readToolInput(rawJson);
	if (content.kind === 'raw')
		return {
			text: /^\s*\{\s*\}\s*$/u.test(content.text)
				? 'Empty arguments {}'
				: onOneLine(shorten(content.text, maxLiteralCharacters)),
			omittedFields: 0,
		};
	const shown = content.members.slice(0, maxShownFields);
	return {
		text: onOneLine(
			shown.map(({ name, value }) => `${fieldName(name)}: ${fieldValue(value)}`).join(' · '),
		),
		omittedFields: content.members.length - shown.length,
	};
}

/** `142 B`, `134.2 KiB` or `1.5 MiB`. */
export function formatArgumentsSize(bytes: number): string {
	if (bytes < 1024) return `${String(bytes)} B`;
	const kibibytes = bytes / 1024;
	return kibibytes < 1023.95
		? `${kibibytes.toFixed(1)} KiB`
		: `${(kibibytes / 1024).toFixed(1)} MiB`;
}
