import { cn } from 'cn';
import { CheckIcon, CircleIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { ApprovalLinkPopover } from './approval-link-popover';

export interface MarkdownViewProps {
	readonly markdown: string;
	readonly className?: string;
	readonly profile?: 'full' | 'approval';
}

const EXTERNAL_LINK_PATTERN = /^https?:\/\//iu;
const MENTION_PATTERN = /^@[a-z0-9._-]+$/iu;

/**
 * Inline code is blue mono text with no box; block code sits in `pre`, which owns the frame and
 * keeps its code in the neutral foreground.
 */
const markdownComponents: Components = {
	h1: ({ node: _node, className, ...props }) => (
		<h1 className={cn('mt-4 mb-2 text-lg font-semibold text-foreground', className)} {...props} />
	),
	h2: ({ node: _node, className, ...props }) => (
		<h2 className={cn('mt-4 mb-2 text-base font-semibold text-foreground', className)} {...props} />
	),
	h3: ({ node: _node, className, ...props }) => (
		<h3 className={cn('mt-3 mb-1.5 text-sm font-semibold text-foreground', className)} {...props} />
	),
	h4: ({ node: _node, className, ...props }) => (
		<h4 className={cn('mt-2.5 mb-1 text-xs font-semibold text-foreground', className)} {...props} />
	),
	del: ({ node: _node, className, ...props }) => (
		<del className={cn('text-muted-foreground line-through', className)} {...props} />
	),
	p: ({ node: _node, className, ...props }) => (
		<p className={cn('my-2 leading-relaxed', className)} {...props} />
	),
	// A bold `@name` is a mention: blue bold, like the prototype's reader.
	strong: ({ node: _node, className, ...props }) => (
		<strong
			className={cn(
				'font-semibold',
				typeof props.children === 'string' && MENTION_PATTERN.test(props.children.trim())
					? 'text-primary-text'
					: 'text-foreground',
				className,
			)}
			{...props}
		/>
	),
	a: ({ node: _node, className, href, ...props }) => (
		<a
			className={cn('text-primary-text underline underline-offset-2 hover:text-primary', className)}
			href={href}
			rel="noopener noreferrer"
			{...(href !== undefined && EXTERNAL_LINK_PATTERN.test(href) ? { target: '_blank' } : {})}
			{...props}
		/>
	),
	ul: ({ node: _node, className, ...props }) => (
		<ul className={cn('my-2 list-disc space-y-1 pl-5', className)} {...props} />
	),
	ol: ({ node: _node, className, ...props }) => (
		<ol className={cn('my-2 list-decimal space-y-1 pl-5', className)} {...props} />
	),
	li: ({ node: _node, className, ...props }) => (
		<li className={cn('[&.task-list-item]:list-none', className)} {...props} />
	),
	// A task-list checkbox keeps its real (visually hidden) input; a green check or an amber circle shows.
	input: ({ node: _node, className, ...props }) =>
		props.type === 'checkbox' ? (
			<span className="mr-2 inline-flex shrink-0 items-center align-text-bottom">
				<input className={cn('sr-only', className)} {...props} />
				{props.checked === true ? (
					<CheckIcon className="size-3.5 text-positive" aria-hidden="true" />
				) : (
					<CircleIcon className="size-3.5 text-warning" aria-hidden="true" />
				)}
			</span>
		) : (
			<input className={cn('mr-1.5 align-middle accent-primary', className)} {...props} />
		),
	blockquote: ({ node: _node, className, ...props }) => (
		<blockquote
			className={cn('my-2 border-l-2 border-border-strong pl-3 text-muted-foreground', className)}
			{...props}
		/>
	),
	code: ({ node: _node, className, ...props }) => (
		<code className={cn('font-mono text-xs text-primary-text', className)} {...props} />
	),
	pre: ({ node: _node, className, ...props }) => (
		<pre
			className={cn(
				'my-2 overflow-x-auto rounded-md border border-border-subtle bg-input p-3 font-mono text-xs leading-relaxed [&>code]:border-0 [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-foreground',
				className,
			)}
			{...props}
		/>
	),
	table: ({ node: _node, className, ...props }) => (
		<div className="my-2 max-w-full overflow-x-auto" data-slot="markdown-table-scroll">
			<table className={cn('w-full border-collapse text-xs', className)} {...props} />
		</div>
	),
	th: ({ node: _node, className, ...props }) => (
		<th
			className={cn(
				'border border-border-subtle bg-muted px-2 py-1 text-left font-semibold text-foreground',
				className,
			)}
			{...props}
		/>
	),
	td: ({ node: _node, className, ...props }) => (
		<td className={cn('border border-border-subtle px-2 py-1 align-top', className)} {...props} />
	),
	hr: ({ node: _node, className, ...props }) => (
		<hr className={cn('my-3 border-border-subtle', className)} {...props} />
	),
};

function ApprovalHeading({
	children,
	className,
}: {
	readonly children?: ReactNode;
	readonly className?: string | undefined;
}): ReactElement {
	return <p className={cn('my-2 font-semibold text-foreground', className)}>{children}</p>;
}

// Approval prose cannot imitate card headings or status icons. Links open a preview first.
const approvalMarkdownComponents: Components = {
	...markdownComponents,
	h1: ApprovalHeading,
	h2: ApprovalHeading,
	h3: ApprovalHeading,
	h4: ApprovalHeading,
	h5: ApprovalHeading,
	h6: ApprovalHeading,
	a: ({ href, children }) =>
		href ? (
			<ApprovalLinkPopover href={href}>{children}</ApprovalLinkPopover>
		) : (
			<span>{children}</span>
		),
	input: ({ type, checked }) =>
		type === 'checkbox' ? (
			<span
				data-slot="approval-task-marker"
				className="mr-1.5 font-mono text-xs text-muted-foreground"
			>
				{checked === true ? '[x]' : '[ ]'}
			</span>
		) : null,
	img: ({ alt, src }) => <span>{alt || (typeof src === 'string' ? src : '')}</span>,
};

/**
 * Renders untrusted Markdown (GFM) as React elements. Raw HTML is never interpreted (no
 * rehype-raw, no innerHTML), and react-markdown's default URL transform drops script URLs.
 */
export function MarkdownView({
	markdown,
	className,
	profile = 'full',
}: MarkdownViewProps): ReactElement {
	return (
		<div
			data-slot="markdown-view"
			className={cn(
				'min-w-0 text-sm break-words text-foreground [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
				className,
			)}
		>
			<Markdown
				remarkPlugins={[remarkGfm]}
				components={profile === 'approval' ? approvalMarkdownComponents : markdownComponents}
			>
				{markdown}
			</Markdown>
		</div>
	);
}
