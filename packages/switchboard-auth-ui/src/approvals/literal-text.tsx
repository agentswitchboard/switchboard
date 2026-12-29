import { cn } from 'cn';
import type { ReactElement } from 'react';

import { isBlankLiteralText, visibleLiteralText } from './visible-literal-text';

const literalTextStyles = {
	/** What a request is about. */
	title: 'text-base font-semibold tracking-tight wrap-anywhere text-foreground',
	/** Tool arguments and commands, drawn like the Target box. */
	command: 'font-mono text-xs break-all text-foreground',
	/** The name of a tool argument, above its value. */
	name: 'font-mono text-xs font-semibold break-all text-muted-foreground',
	/** A sentence written by an agent or a person. */
	prose: 'text-sm wrap-anywhere text-foreground',
	/** A short hint under a field label. */
	hint: 'text-xs wrap-anywhere text-faint-foreground',
};

export type LiteralTextPlace =
	| 'approval-title'
	| 'approval-description'
	| 'question-prompt'
	| 'question-field-description'
	| 'full-access-note'
	| 'tool-name'
	| 'tool-input'
	| 'tool-input-name'
	| 'tool-input-value'
	| 'tool-change-path'
	| 'tool-change-old'
	| 'tool-change-new'
	| 'tool-text'
	| 'tool-location-path'
	| 'tool-attachment-name';

/**
 * Shows request text exactly as it was sent. Every character, space and line break stays, and all of
 * it is on the page: the text is not parsed, cut or put in a scroll area. A character that would not
 * show is named in its place.
 */
export function LiteralText(props: {
	readonly place: LiteralTextPlace;
	readonly text: string;
	readonly look: keyof typeof literalTextStyles;
	/** Says so beside text that has nothing to see: none at all, or only spaces and line breaks. */
	readonly blankNotes?: { readonly empty: string; readonly blank: string };
}): ReactElement {
	const { blankNotes, text } = props;
	const blank = blankNotes !== undefined && isBlankLiteralText(text);
	const shown = (
		<p
			data-sb-literal-text={props.place}
			className={cn(
				'min-w-0',
				blank ? 'rounded-sm bg-muted whitespace-break-spaces' : 'whitespace-pre-wrap',
				literalTextStyles[props.look],
			)}
		>
			{visibleLiteralText(text)}
		</p>
	);
	if (!blank) return shown;
	return (
		<div className="flex min-w-0 flex-wrap items-baseline">
			{shown}
			{text === '' ? (
				<span className="text-xs text-faint-foreground">{blankNotes.empty}</span>
			) : (
				<span className="pl-1.5 text-xs text-faint-foreground">{blankNotes.blank}</span>
			)}
		</div>
	);
}
