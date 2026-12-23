import { Popover } from '@base-ui/react/popover';
import { CheckIcon, CopyIcon, ExternalLinkIcon, XIcon } from 'lucide-react';
import { useRef, useState, type ReactElement, type ReactNode } from 'react';

import { Button, buttonVariants } from '../ui/button';

export interface ApprovalLinkPopoverProps {
	readonly href: string;
	readonly children: ReactNode;
	/** Optional URL or domain classifier result for the preview. */
	readonly classifierSlot?: ReactNode;
}

const EXTERNAL_LINK_PATTERN = /^https?:\/\//iu;

function parseDisplayHost(href: string): string | null {
	try {
		const parsed = new URL(href);
		return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.host.length > 0
			? parsed.host
			: null;
	} catch {
		return null;
	}
}

export function ApprovalLinkPopover({
	href,
	children,
	classifierSlot,
}: ApprovalLinkPopoverProps): ReactElement {
	const [open, setOpen] = useState(false);
	const [copied, setCopied] = useState(false);
	const pendingCopy = useRef<Promise<void> | undefined>(undefined);
	const host = parseDisplayHost(href);
	const label = typeof children === 'string' ? children.trim() : '';
	const labelText = label && label !== href ? label : 'External link';

	function copyUrl(): void {
		const write = navigator.clipboard?.writeText(href);
		pendingCopy.current = write;
		void write
			?.then(() => {
				if (pendingCopy.current === write) setCopied(true);
			})
			.catch(() => undefined);
	}

	return (
		<Popover.Root
			modal={false}
			open={open}
			onOpenChange={(nextOpen) => {
				setOpen(nextOpen);
				if (!nextOpen) {
					pendingCopy.current = undefined;
					setCopied(false);
				}
			}}
		>
			<Popover.Trigger
				render={
					<button
						type="button"
						data-slot="approval-link-trigger"
						className="inline cursor-pointer rounded-xs text-left text-primary-text underline underline-offset-2 transition-colors duration-100 hover:text-primary active:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					/>
				}
			>
				{children || labelText}
				<ExternalLinkIcon
					className="ml-0.5 inline size-3 align-baseline opacity-70"
					aria-hidden="true"
				/>
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="start" sideOffset={6} collisionPadding={12} className="z-50">
					<Popover.Popup
						data-slot="approval-link-popover"
						className="approval-link-popup flex flex-col gap-2.5 rounded-lg border border-border bg-popover p-3 text-left shadow-xl outline-none"
					>
						<div className="flex items-start justify-between gap-2">
							<div className="min-w-0 flex-1">
								<Popover.Title className="min-w-0 truncate text-xs font-semibold text-foreground">
									{labelText}
								</Popover.Title>
								{host !== null ? (
									<p
										data-slot="approval-link-host"
										className="truncate font-mono text-xs text-muted-foreground"
									>
										{host}
									</p>
								) : null}
								{classifierSlot !== undefined ? (
									<div data-slot="approval-link-classifier" className="mt-1">
										{classifierSlot}
									</div>
								) : null}
							</div>
							<Popover.Close
								render={
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										aria-label="Close link preview"
									/>
								}
							>
								<XIcon className="size-3.5" aria-hidden="true" />
							</Popover.Close>
						</div>
						<div
							data-slot="approval-link-url"
							className="max-h-24 overflow-y-auto rounded-md border border-border-subtle bg-input px-2.5 py-2 font-mono text-xs break-all text-foreground select-all"
						>
							{href}
						</div>
						<div className="flex flex-wrap items-center justify-end gap-2">
							<Button type="button" variant="outline" size="sm" phoneHitbox onClick={copyUrl}>
								{copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
								{copied ? 'Copied' : 'Copy'}
							</Button>
							<Popover.Close
								nativeButton={false}
								role="link"
								render={
									<a
										data-slot="approval-link-open"
										href={href}
										rel="noopener noreferrer"
										{...(EXTERNAL_LINK_PATTERN.test(href) ? { target: '_blank' } : {})}
										className={buttonVariants({
											variant: 'default',
											size: 'sm',
											phoneHitbox: true,
										})}
									/>
								}
							>
								<span>Open link</span>
								<ExternalLinkIcon className="size-3.5" aria-hidden="true" />
							</Popover.Close>
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
