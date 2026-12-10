import { cn } from 'cn';
import { lazy, Suspense, type ReactElement } from 'react';

import type { MarkdownComposerProps } from './markdown-composer-props';

export type { MarkdownComposerProps } from './markdown-composer-props';

const LazyTipTapEditorInner = lazy(async () => {
	const editorModule = await import('./tiptap-editor-inner');
	return { default: editorModule.TipTapEditorInner };
});

function MarkdownComposerLoading(props: {
	readonly ariaLabel: string | undefined;
	readonly className: string | undefined;
}): ReactElement {
	return (
		<div
			aria-busy="true"
			aria-label={props.ariaLabel ?? 'Message'}
			data-slot="markdown-composer-loading"
			className={cn('min-h-20 rounded-md border border-border bg-input', props.className)}
		/>
	);
}

/**
 * Rich Markdown input. TipTap and ProseMirror load on first mount (not with the page), so screens
 * that never open a composer never download them. Enter adds a line; ⌘/Ctrl+Enter submits.
 */
export function MarkdownComposer(props: MarkdownComposerProps): ReactElement {
	return (
		<Suspense
			fallback={<MarkdownComposerLoading ariaLabel={props.ariaLabel} className={props.className} />}
		>
			<LazyTipTapEditorInner {...props} />
		</Suspense>
	);
}
