import { cn } from 'cn';
import type { ReactElement } from 'react';

const literalTextStyles = {
	/** Tool arguments and commands, drawn like the Target box. */
	command: 'font-mono text-xs break-all text-foreground',
	/** A sentence written by an agent or a person. */
	prose: 'text-sm wrap-anywhere text-foreground',
	/** A short hint under a field label. */
	hint: 'text-xs wrap-anywhere text-faint-foreground',
};

/**
 * Shows request text exactly as it was sent. Every character, space and line break stays, and all of
 * it is on the page: the text is not parsed, cut or put in a scroll area.
 */
export function LiteralText(props: {
	readonly place: 'approval-description' | 'question-field-description' | 'full-access-note';
	readonly text: string;
	readonly look: keyof typeof literalTextStyles;
}): ReactElement {
	return (
		<p
			data-sb-literal-text={props.place}
			className={cn('min-w-0 whitespace-pre-wrap', literalTextStyles[props.look])}
		>
			{props.text}
		</p>
	);
}
