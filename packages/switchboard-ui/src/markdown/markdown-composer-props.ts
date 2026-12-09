/** Markdown strings cross this boundary in both directions; editor documents never leave it. */
export interface MarkdownComposerProps {
	readonly value: string;
	readonly onChange: (markdown: string) => void;
	readonly onSubmit?: (markdown: string) => void;
	readonly placeholder?: string;
	readonly disabled?: boolean;
	readonly autoFocus?: boolean;
	readonly ariaLabel?: string;
	readonly className?: string;
}
