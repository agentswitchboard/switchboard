import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import type { MarkdownView, MarkdownViewProps } from '@agent-collaboration/switchboard-ui/markdown';
import { cn } from 'cn';
import { Suspense, useState, type ReactElement } from 'react';

let loadedView: typeof MarkdownView | null = null;
async function loadMarkdown(): Promise<{ default: typeof MarkdownView }> {
	const markdown = await import('@agent-collaboration/switchboard-ui/markdown');
	loadedView = markdown.MarkdownView;
	return { default: loadedView };
}
const LazyMarkdownView = lazyChunk(loadMarkdown);
export function prefetchMarkdownText(): void {
	if (!loadedView) void loadMarkdown().catch(() => undefined);
}

const textTones = {
	default: 'text-foreground',
	muted: 'text-muted-foreground',
	faint: 'text-faint-foreground',
};

export function LazyMarkdownText({
	markdown,
	profile = 'full',
	tone = 'default',
	size = 'sm',
}: {
	readonly markdown: string;
	readonly profile?: MarkdownViewProps['profile'];
	readonly tone?: keyof typeof textTones;
	readonly size?: 'sm' | 'xs';
}): ReactElement {
	const typography = cn(size === 'xs' ? 'text-xs' : 'text-sm', textTones[tone]);
	const [View] = useState(() => loadedView);
	if (View)
		return (
			<View markdown={markdown} profile={profile} className={cn('wrap-anywhere', typography)} />
		);
	return (
		<ChunkErrorBoundary onRetry={LazyMarkdownView.retry}>
			<Suspense
				fallback={
					<p className={cn('min-w-0 whitespace-pre-wrap wrap-anywhere', typography)}>{markdown}</p>
				}
			>
				<LazyMarkdownView
					markdown={markdown}
					profile={profile}
					className={cn('wrap-anywhere', typography)}
				/>
			</Suspense>
		</ChunkErrorBoundary>
	);
}
