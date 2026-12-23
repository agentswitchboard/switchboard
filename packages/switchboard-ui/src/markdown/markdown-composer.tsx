import { cn } from 'cn';
import { Suspense, useState, type ReactElement } from 'react';

import { ChunkErrorBoundary, lazyChunk } from '../primitives/chunk-error-boundary';
import { Skeleton } from '../ui/skeleton';
import type { MarkdownComposerProps } from './markdown-composer-props';
import type { TipTapEditorInner } from './tiptap-editor-inner';

export type { MarkdownComposerProps } from './markdown-composer-props';

let loadedEditor: typeof TipTapEditorInner | null = null;
async function loadEditor(): Promise<{ default: typeof TipTapEditorInner }> {
	const { TipTapEditorInner: Editor } = await import('./tiptap-editor-inner');
	loadedEditor = Editor;
	return { default: Editor };
}
const LazyTipTapEditorInner = lazyChunk(loadEditor);

export async function prefetchMarkdownComposer(): Promise<void> {
	if (!loadedEditor) await loadEditor();
}

function MarkdownComposerLoading({ ariaLabel, className }: MarkdownComposerProps): ReactElement {
	return (
		<div
			aria-busy="true"
			aria-label={ariaLabel ?? 'Message'}
			data-slot="markdown-composer-loading"
			className={cn(
				'flex shrink-0 flex-col overflow-hidden rounded-md border border-border bg-input',
				className,
			)}
		>
			<div className="flex items-center gap-2 border-b border-border-subtle bg-elevated/40 px-2 py-2.5">
				<Skeleton size="sm" />
				<Skeleton size="sm" />
			</div>
			<div className="flex min-h-20 flex-col gap-2 px-3 py-2">
				<Skeleton size="md" />
				<Skeleton size="sm" />
			</div>
		</div>
	);
}

export function MarkdownComposer(props: MarkdownComposerProps): ReactElement {
	// Keep the cold editor mounted through its first controlled update.
	const [LoadedEditor] = useState(() => loadedEditor);
	if (LoadedEditor) return <LoadedEditor {...props} />;
	const fallback = <MarkdownComposerLoading {...props} />;
	return (
		<ChunkErrorBoundary onRetry={LazyTipTapEditorInner.retry}>
			<Suspense fallback={fallback}>
				<LazyTipTapEditorInner {...props} loadingFallback={fallback} />
			</Suspense>
		</ChunkErrorBoundary>
	);
}
