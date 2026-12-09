import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { cn } from 'cn';
import {
	AlertCircleIcon,
	CommandIcon,
	CornerDownLeftIcon,
	RotateCwIcon,
	SparklesIcon,
	XIcon,
} from 'lucide-react';
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactElement,
	type ReactNode,
	type RefObject,
} from 'react';

import type {
	ComposerStreamError,
	ComposerStreamPhase,
	ComposerViewValidationResult,
} from './stream-compiler';

export interface RequestBarQuickChip {
	readonly id: string;
	readonly label: string;
	readonly icon?: ReactNode;
	readonly onSelect: () => void;
}

export interface RequestBarProps<TView> {
	readonly activeView: TView | null;
	readonly activeDraftView?: TView | null;
	readonly validateView: (candidate: unknown) => ComposerViewValidationResult<TView>;
	readonly renderView: (view: TView) => ReactNode;
	readonly renderDraftView?: (view: TView) => ReactNode;
	readonly quickChips?: readonly RequestBarQuickChip[];
	readonly placeholder?: string;
	readonly query?: string;
	readonly onQueryChange?: (nextQuery: string) => void;
	readonly onSubmitPrompt: (prompt: string) => void;
	readonly activeViewComposed?: boolean;
	readonly streamPhase?: ComposerStreamPhase;
	readonly streamError?: ComposerStreamError | null;
	readonly onRetryStream?: () => void;
	readonly onDismissStream?: () => void;
	readonly draftBlockedNotice?: string | null;
	readonly onDismissDraftBlockedNotice?: () => void;
	/** Focus the input when the bar mounts (default `true`). */
	readonly autoFocusOnMount?: boolean;
	/** Phone layout: hides the `⌘K` hint regardless of viewport width. */
	readonly isPhone?: boolean;
	/** Single-line status shown in the in-bar shelf while a view streams. */
	readonly streamingStatusLabel?: string;
	/** The bar's input, for a host control (the shell's top-bar `⌘K`) that focuses the bar. */
	readonly inputRef?: RefObject<HTMLInputElement | null>;
}

const REQUEST_BAR_INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="button"]';

function isInsideInteractiveControl(target: EventTarget | null): boolean {
	return target instanceof Element && target.closest(REQUEST_BAR_INTERACTIVE_SELECTOR) !== null;
}

export function RequestBar<TView>({
	activeView,
	activeDraftView = null,
	validateView,
	renderView,
	renderDraftView,
	quickChips = [],
	placeholder = 'Filter or ask Switchboard…',
	query,
	onQueryChange,
	onSubmitPrompt,
	activeViewComposed,
	streamPhase = 'idle',
	streamError = null,
	onRetryStream,
	onDismissStream,
	draftBlockedNotice = null,
	onDismissDraftBlockedNotice,
	autoFocusOnMount = true,
	isPhone = false,
	streamingStatusLabel,
	inputRef: hostInputRef,
}: RequestBarProps<TView>): ReactElement {
	const [internalPrompt, setInternalPrompt] = useState('');
	const [lastSubmittedPrompt, setLastSubmittedPrompt] = useState<string | null>(null);
	const prompt = query ?? internalPrompt;
	const setPrompt = useCallback(
		(next: string): void => {
			setInternalPrompt(next);
			onQueryChange?.(next);
		},
		[onQueryChange],
	);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const attachInput = useCallback(
		(element: HTMLInputElement | null): void => {
			inputRef.current = element;
			if (hostInputRef !== undefined) hostInputRef.current = element;
		},
		[hostInputRef],
	);
	const autoFocusOnMountRef = useRef(autoFocusOnMount);

	useEffect((): void => {
		if (autoFocusOnMountRef.current) {
			inputRef.current?.focus({ preventScroll: true });
		}
	}, []);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent): void => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
				event.preventDefault();
				inputRef.current?.focus();
			}
			if (event.key === 'Escape' && document.activeElement === inputRef.current) {
				setPrompt('');
				inputRef.current?.blur();
			}
		};
		window.addEventListener('keydown', onKeyDown);
		return (): void => {
			window.removeEventListener('keydown', onKeyDown);
		};
	}, [setPrompt]);

	const activeViewValidation = useMemo(
		() => (activeView === null ? null : validateView(activeView)),
		[activeView, validateView],
	);

	const separateDraftView =
		activeDraftView !== null && activeDraftView !== activeView ? activeDraftView : null;
	const activeDraftValidation = useMemo(
		() => (separateDraftView === null ? null : validateView(separateDraftView)),
		[separateDraftView, validateView],
	);

	const handleSubmit = (): void => {
		setLastSubmittedPrompt(prompt.trim());
		onSubmitPrompt(prompt);
	};

	const trimmedPrompt = prompt.trim();
	const hasText = trimmedPrompt.length > 0;
	const isStreaming = streamPhase === 'streaming';
	const hasActiveComposed =
		activeViewValidation?.kind === 'valid' || activeDraftValidation?.kind === 'valid';
	const hasSubmittedView =
		hasActiveComposed && !isStreaming && (!hasText || trimmedPrompt === lastSubmittedPrompt);
	const isStreamedResult =
		activeViewComposed ?? (streamPhase === 'ready' || streamPhase === 'clarified');
	const showComposedBadge = hasSubmittedView && isStreamedResult;
	const draftRenderer = renderDraftView ?? renderView;

	return (
		<div
			data-sb-view="request-bar"
			data-sb-stream-phase={streamPhase}
			className="flex flex-col gap-4"
		>
			<div
				data-sb-request-bar-box=""
				className={cn(
					'sb-request-bar-box relative flex cursor-text flex-col gap-2.5 overflow-hidden rounded-xl border bg-input p-3',
					isStreaming
						? 'border-composer-border ring-2 ring-composer/15'
						: 'border-border focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20',
				)}
				onMouseDown={(event): void => {
					if (isInsideInteractiveControl(event.target)) {
						return;
					}
					event.preventDefault();
					inputRef.current?.focus();
				}}
			>
				<div className="flex items-center gap-2.5">
					<CommandIcon className="size-4 shrink-0 text-primary-text" aria-hidden="true" />
					<input
						ref={attachInput}
						type="text"
						value={prompt}
						onChange={(event): void => {
							setPrompt(event.target.value);
						}}
						onKeyDown={(event): void => {
							if (event.key === 'Enter') {
								event.preventDefault();
								handleSubmit();
							}
						}}
						placeholder={placeholder}
						aria-label="Request Bar"
						className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-faint-foreground"
					/>
					<div className="flex shrink-0 items-center gap-1.5">
						{isStreaming ? (
							onDismissStream === undefined ? null : (
								<Button
									type="button"
									variant="outline"
									shape="pill"
									size="xs"
									className="sb-bar-cancel"
									onClick={(): void => {
										onDismissStream();
										inputRef.current?.focus();
									}}
								>
									{/* Decorative: the shelf below owns the streaming status announcement. */}
									<span aria-hidden="true" className="inline-flex">
										<Spinner />
									</span>
									<span>Cancel</span>
								</Button>
							)
						) : showComposedBadge ? (
							<>
								<Badge variant="composer">Composed</Badge>
								{hasText ? (
									<Button
										type="button"
										variant="ghost-faint"
										size="icon-xs"
										aria-label="Clear filter"
										onClick={(): void => {
											setPrompt('');
											setLastSubmittedPrompt(null);
										}}
									>
										<XIcon className="size-3.5" aria-hidden="true" />
									</Button>
								) : null}
							</>
						) : hasText ? (
							<>
								<Button
									type="button"
									variant="ghost-faint"
									size="icon-xs"
									aria-label="Clear filter"
									onClick={(): void => {
										setPrompt('');
										setLastSubmittedPrompt(null);
									}}
								>
									<XIcon className="size-3.5" aria-hidden="true" />
								</Button>
								{hasSubmittedView ? null : (
									<Button type="button" variant="secondary" size="xs" onClick={handleSubmit}>
										<CornerDownLeftIcon className="size-3" aria-hidden="true" />
										<span>Ask</span>
									</Button>
								)}
							</>
						) : isPhone ? null : (
							<kbd className="hidden h-7 items-center rounded-md border border-border-subtle bg-accent/55 px-2 font-mono text-xs text-faint-foreground sm:inline-flex">
								⌘K
							</kbd>
						)}
					</div>
				</div>
				{quickChips.length > 0 ? (
					<div
						data-sb-request-bar-chips=""
						className="sb-chips-scroll flex flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible"
					>
						{quickChips.map((chip) => (
							<Button
								key={chip.id}
								type="button"
								variant="chip"
								size="2xs"
								shape="pill"
								className="sb-phone-hitbox shrink-0"
								onClick={chip.onSelect}
							>
								{chip.icon ?? null}
								<span>{chip.label}</span>
							</Button>
						))}
					</div>
				) : null}
				<div className="sb-bar-shelf" data-open={isStreaming ? 'true' : 'false'}>
					<div className="sb-bar-shelf-inner">
						{isStreaming ? (
							<div
								role="status"
								className="flex items-center gap-2 border-t border-border-subtle pt-2.5 text-xs text-muted-foreground"
							>
								<SparklesIcon className="size-3.5 shrink-0 text-composer" aria-hidden="true" />
								<span className="truncate">
									{streamingStatusLabel ?? 'Checking passkeys & approvals…'}
								</span>
							</div>
						) : null}
					</div>
				</div>
				{isStreaming ? <div aria-hidden="true" className="sb-bar-beam" /> : null}
			</div>

			{draftBlockedNotice !== null && draftBlockedNotice.length > 0 ? (
				<Alert variant="warning">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
					<div className="flex flex-1 flex-wrap items-center justify-between gap-2">
						<div>
							<AlertTitle>Active draft preserved</AlertTitle>
							<AlertDescription>{draftBlockedNotice}</AlertDescription>
						</div>
						{onDismissDraftBlockedNotice === undefined ? null : (
							<Button type="button" variant="ghost" size="xs" onClick={onDismissDraftBlockedNotice}>
								<XIcon className="size-3" aria-hidden="true" />
								<span>Dismiss</span>
							</Button>
						)}
					</div>
				</Alert>
			) : null}

			{streamError !== null ? (
				<Alert variant="warning">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
					<div className="flex flex-1 flex-wrap items-start justify-between gap-3">
						<div>
							<AlertTitle>Switchboard could not compose that request</AlertTitle>
							<AlertDescription>
								{streamError.message} Local quick actions remain available above.
							</AlertDescription>
						</div>
						<div className="flex items-center gap-1.5">
							{streamError.retryable && onRetryStream !== undefined ? (
								<Button type="button" variant="secondary" size="xs" onClick={onRetryStream}>
									<RotateCwIcon className="size-3" aria-hidden="true" />
									<span>Retry</span>
								</Button>
							) : null}
							{onDismissStream === undefined ? null : (
								<Button type="button" variant="ghost" size="xs" onClick={onDismissStream}>
									<XIcon className="size-3" aria-hidden="true" />
									<span>Dismiss</span>
								</Button>
							)}
						</div>
					</div>
				</Alert>
			) : null}

			{activeViewValidation?.kind === 'valid' ? renderView(activeViewValidation.view) : null}
			{activeDraftValidation?.kind === 'valid' ? (
				<div data-sb-draft-panel="active">{draftRenderer(activeDraftValidation.view)}</div>
			) : null}
			{activeViewValidation?.kind === 'rejected' ? (
				<Alert variant="warning">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
					<div className="flex flex-1 flex-wrap items-start justify-between gap-3">
						<div>
							<AlertTitle>Switchboard could not show this response</AlertTitle>
							<AlertDescription>
								The composed view did not match the Switchboard schema, so nothing from it was
								rendered.
							</AlertDescription>
						</div>
						<div className="flex items-center gap-1.5">
							{onRetryStream === undefined ? null : (
								<Button type="button" variant="secondary" size="xs" onClick={onRetryStream}>
									<RotateCwIcon className="size-3" aria-hidden="true" />
									<span>Retry</span>
								</Button>
							)}
							{onDismissStream === undefined ? null : (
								<Button type="button" variant="ghost" size="xs" onClick={onDismissStream}>
									<XIcon className="size-3" aria-hidden="true" />
									<span>Dismiss</span>
								</Button>
							)}
						</div>
					</div>
				</Alert>
			) : null}
		</div>
	);
}
