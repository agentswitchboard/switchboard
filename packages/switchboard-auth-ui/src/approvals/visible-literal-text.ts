/**
 * Characters that a browser draws as nothing, as an ordinary space, or by reordering the text around
 * them: controls, direction marks, zero-width and other default-ignorable characters, line and
 * paragraph separators, every space but U+0020, the blank Braille cell and unpaired surrogates.
 */
const hiddenCharacters =
	/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\u00a0\u1680\u2000-\u200a\u202f\u205f\u2800\u3000\ufff9-\ufffb]/gu;

function nameHiddenCharacter(character: string): string {
	if (character === '\n' || character === '\t') return character;
	const codePoint = character.codePointAt(0) ?? 0;
	return `<U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}>`;
}

/**
 * Request text as a person can check it: every hidden character is named in place, such as
 * `<U+202E>`, so a command never looks different from what runs. Letters of every script, ordinary
 * spaces, tabs and line feeds stay as they are.
 */
export function visibleLiteralText(text: string): string {
	return text.replace(hiddenCharacters, nameHiddenCharacter);
}

/** True when the text would draw as empty space: nothing, or only spaces, tabs and line feeds. */
export function isBlankLiteralText(text: string): boolean {
	return !/[^ \t\n]/u.test(text);
}
