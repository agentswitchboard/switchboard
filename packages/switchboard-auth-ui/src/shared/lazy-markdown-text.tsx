import type { MarkdownView } from '@agent-collaboration/switchboard-ui/markdown';
import { cn } from 'cn';
import { lazy, Suspense, type ReactElement } from 'react';

let loadedView: typeof MarkdownView | null = null;
async function loadMarkdown(): Promise<{ default: typeof MarkdownView }> {
	const markdown = await import('@agent-collaboration/switchboard-ui/markdown');
	loadedView = markdown.MarkdownView;
	return { default: loadedView };
}
const LazyMarkdownView = lazy(loadMarkdown);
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
	tone = 'default',
	size = 'sm',
}: {
	readonly markdown: string;
	readonly tone?: keyof typeof textTones;
	readonly size?: 'sm' | 'xs';
}): ReactElement {
	const typography = cn(size === 'xs' ? 'text-xs' : 'text-sm', textTones[tone]);
	const View = loadedView;
	if (View) return <View markdown={markdown} className={cn('wrap-anywhere', typography)} />;
	return (
		<Suspense
			fallback={
				<p className={cn('min-w-0 whitespace-pre-wrap wrap-anywhere', typography)}>{markdown}</p>
			}
		>
			<LazyMarkdownView markdown={markdown} className={cn('wrap-anywhere', typography)} />
		</Suspense>
	);
}
