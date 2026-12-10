import { Placeholder } from '@tiptap/extension-placeholder';
import { Markdown } from '@tiptap/markdown';
import { EditorContent, useEditor } from '@tiptap/react';
import { StarterKit } from '@tiptap/starter-kit';
import { cn } from 'cn';
import { useEffect, useRef, type ReactElement } from 'react';

import type { MarkdownComposerProps } from './markdown-composer-props';

const EDITOR_CONTENT_CLASS =
	'markdown-composer-editor min-h-20 px-3 py-2 text-sm text-foreground outline-none [&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-xs [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:font-mono [&_pre]:text-xs [&_ul]:list-disc [&_ul]:pl-5';

/** The serializer ends block content with blank lines; the draft string carries none. */
function trimTrailingBlankLines(markdown: string): string {
	return markdown.replace(/\n+$/u, '');
}

function isSubmitShortcut(event: KeyboardEvent): boolean {
	return event.key === 'Enter' && (event.metaKey || event.ctrlKey);
}

/**
 * The TipTap v3 editor behind `MarkdownComposer`. Loaded only through `React.lazy`, so TipTap and
 * ProseMirror stay out of any bundle until a composer mounts. Markdown strings in, Markdown out.
 */
export function TipTapEditorInner({
	value,
	onChange,
	onSubmit,
	placeholder,
	disabled = false,
	autoFocus = false,
	ariaLabel,
	className,
}: MarkdownComposerProps): ReactElement {
	// The editor's callbacks are created once; refs keep them pointing at the latest props.
	const onChangeRef = useRef(onChange);
	const onSubmitRef = useRef(onSubmit);
	const disabledRef = useRef(disabled);
	// The Markdown this editor last emitted or loaded: an echo of it is not an external change.
	const lastSyncedMarkdownRef = useRef(value);
	useEffect(() => {
		onChangeRef.current = onChange;
		onSubmitRef.current = onSubmit;
		disabledRef.current = disabled;
	});

	const editor = useEditor({
		extensions: [
			StarterKit,
			Markdown,
			Placeholder.configure({ placeholder: placeholder ?? 'Write in Markdown…' }),
		],
		content: value,
		contentType: 'markdown',
		// The page CSP refuses runtime <style> tags; theme.css carries the editor rules instead.
		injectCSS: false,
		editable: !disabled,
		autofocus: autoFocus ? 'end' : false,
		editorProps: {
			attributes: {
				role: 'textbox',
				'aria-multiline': 'true',
				'aria-label': ariaLabel ?? 'Message',
				class: EDITOR_CONTENT_CLASS,
			},
			handleKeyDown: (view, event): boolean => {
				if (!isSubmitShortcut(event)) return false;
				event.preventDefault();
				const submit = onSubmitRef.current;
				const markdown = lastSyncedMarkdownRef.current;
				if (
					submit !== undefined &&
					!disabledRef.current &&
					view.editable &&
					markdown.trim() !== ''
				) {
					submit(markdown);
				}
				return true;
			},
		},
		onUpdate: ({ editor: updatedEditor }): void => {
			const markdown = updatedEditor.isEmpty
				? ''
				: trimTrailingBlankLines(updatedEditor.getMarkdown());
			if (markdown === lastSyncedMarkdownRef.current) return;
			lastSyncedMarkdownRef.current = markdown;
			onChangeRef.current(markdown);
		},
	});

	// Loads a value that changed outside the editor (a restored or cleared draft) without echoing it.
	useEffect(() => {
		if (value === lastSyncedMarkdownRef.current) return;
		lastSyncedMarkdownRef.current = value;
		editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
	}, [editor, value]);

	useEffect(() => {
		editor.setEditable(!disabled, false);
	}, [editor, disabled]);

	return (
		<EditorContent
			editor={editor}
			data-slot="markdown-composer-editor"
			className={cn(
				'max-h-48 min-h-20 overflow-y-auto rounded-md border border-border bg-input transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/25',
				disabled ? 'cursor-not-allowed opacity-50' : '',
				className,
			)}
		/>
	);
}
