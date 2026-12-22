import { Placeholder } from '@tiptap/extension-placeholder';
import { Markdown } from '@tiptap/markdown';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { StarterKit } from '@tiptap/starter-kit';
import { cn } from 'cn';
import {
	BoldIcon,
	CodeIcon,
	FileCode2Icon,
	Heading2Icon,
	ItalicIcon,
	ListIcon,
	ListOrderedIcon,
	QuoteIcon,
	StrikethroughIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, type ReactElement } from 'react';

import { Button } from '../ui/button';
import { IconTooltip } from '../ui/tooltip';
import type { MarkdownComposerProps } from './markdown-composer-props';

const formattingTools = [
	{
		label: 'Bold',
		icon: BoldIcon,
		mark: 'bold',
		toggle: (editor: Editor) => editor.chain().focus().toggleBold().run(),
	},
	{
		label: 'Italic',
		icon: ItalicIcon,
		mark: 'italic',
		toggle: (editor: Editor) => editor.chain().focus().toggleItalic().run(),
	},
	{
		label: 'Strikethrough',
		icon: StrikethroughIcon,
		mark: 'strike',
		toggle: (editor: Editor) => editor.chain().focus().toggleStrike().run(),
	},
	{
		label: 'Inline code',
		icon: CodeIcon,
		mark: 'code',
		toggle: (editor: Editor) => editor.chain().focus().toggleCode().run(),
	},
	{
		label: 'Code block',
		icon: FileCode2Icon,
		mark: 'codeBlock',
		toggle: (editor: Editor) => editor.chain().focus().toggleCodeBlock().run(),
	},
	{
		label: 'Heading',
		icon: Heading2Icon,
		mark: 'heading',
		toggle: (editor: Editor) => editor.chain().focus().toggleHeading({ level: 2 }).run(),
	},
	{
		label: 'Bullet list',
		icon: ListIcon,
		mark: 'bulletList',
		toggle: (editor: Editor) => editor.chain().focus().toggleBulletList().run(),
	},
	{
		label: 'Ordered list',
		icon: ListOrderedIcon,
		mark: 'orderedList',
		toggle: (editor: Editor) => editor.chain().focus().toggleOrderedList().run(),
	},
	{
		label: 'Blockquote',
		icon: QuoteIcon,
		mark: 'blockquote',
		toggle: (editor: Editor) => editor.chain().focus().toggleBlockquote().run(),
	},
] as const;

function MarkdownToolbar({
	editor,
	disabled,
}: {
	readonly editor: Editor;
	readonly disabled: boolean;
}): ReactElement {
	const active = useEditorState({
		editor,
		selector: ({ editor: current }) =>
			formattingTools.map(({ mark }) =>
				mark === 'heading' ? current.isActive('heading', { level: 2 }) : current.isActive(mark),
			),
	});
	return (
		<div
			role="toolbar"
			aria-label="Markdown formatting"
			className="flex flex-wrap items-center gap-0.5 border-b border-border-subtle bg-elevated/40 px-1.5 py-1 [&>[aria-pressed=true]]:bg-control-active [&>[aria-pressed=true]]:text-foreground"
		>
			{formattingTools.map(({ label, icon: Icon, toggle }, index) => (
				<IconTooltip key={label} label={label}>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={label}
						aria-pressed={active[index] ?? false}
						disabled={disabled}
						onMouseDown={(event) => event.preventDefault()}
						onClick={(): void => {
							toggle(editor);
						}}
					>
						<Icon aria-hidden="true" />
					</Button>
				</IconTooltip>
			))}
		</div>
	);
}

/** The serializer ends block content with blank lines; the draft string carries none. */
function trimTrailingBlankLines(markdown: string): string {
	return markdown.replace(/\n+$/u, '');
}

function isSubmitShortcut(event: KeyboardEvent): boolean {
	return event.key === 'Enter' && (event.metaKey || event.ctrlKey);
}

/** TipTap owns the document and selection. Only Markdown crosses the draft boundary. */
export function TipTapEditorInner({
	value,
	onChange,
	onSubmit,
	placeholder,
	disabled = false,
	autoFocus = false,
	ariaLabel,
	className,
	loadingFallback,
}: MarkdownComposerProps & { readonly loadingFallback?: ReactElement }): ReactElement | null {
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

	// A suspended render can outlive TipTap's unmounted-editor cleanup. Only the
	// prefetched path needs an editor before commit, to focus within the opening tap.
	const editor: Editor | null = useEditor({
		immediatelyRender: loadingFallback === undefined,
		extensions: [
			StarterKit.configure({ link: { openOnClick: false } }),
			Markdown,
			Placeholder.configure({ placeholder: placeholder ?? 'Write in Markdown…' }),
		],
		content: value,
		contentType: 'markdown',
		// The page CSP refuses runtime <style> tags; theme.css carries the editor rules instead.
		injectCSS: false,
		editable: !disabled,
		autofocus: false,
		editorProps: {
			attributes: {
				role: 'textbox',
				'aria-multiline': 'true',
				'aria-label': ariaLabel ?? 'Message',
				class: 'markdown-composer-editor min-h-20 px-3 py-2 text-sm text-foreground outline-none',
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
		if (!editor || editor.isDestroyed || value === lastSyncedMarkdownRef.current) return;
		lastSyncedMarkdownRef.current = value;
		editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
	}, [editor, value]);

	useEffect(() => {
		if (editor && !editor.isDestroyed) editor.setEditable(!disabled, false);
	}, [editor, disabled]);

	// TipTap's autofocus runs on a timer. Focus the attached view during the opening gesture.
	const focusOnMount = useCallback(
		(frame: HTMLDivElement | null): void => {
			if (!frame || !autoFocus || !editor || editor.isDestroyed || !editor.isEditable) return;
			editor.commands.setTextSelection(editor.state.doc.content.size);
			editor.view.focus();
		},
		[autoFocus, editor],
	);

	if (!editor || editor.isDestroyed) return loadingFallback ?? null;
	return (
		<div
			ref={focusOnMount}
			className={cn(
				'flex min-w-0 shrink-0 flex-col overflow-hidden rounded-md border border-border bg-input transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/25',
				disabled && 'cursor-not-allowed opacity-50',
				className,
			)}
		>
			<MarkdownToolbar editor={editor} disabled={disabled} />
			<EditorContent
				editor={editor}
				data-slot="markdown-composer-editor"
				className="max-h-48 min-h-20 overflow-y-auto"
			/>
		</div>
	);
}
