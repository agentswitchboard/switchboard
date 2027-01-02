import { SendIcon, MessageSquareIcon, MinusIcon, XIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { StatusBadge } from '../chips/status-badge';
import { resolveLivenessTone } from '../tokens/semantic-tones';
import { Alert, AlertDescription, AlertTitle } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { FilterPicker } from '../ui/filter-picker';
import { Spinner } from '../ui/spinner';
import {
	beginComposeDraftSend,
	editComposeDraftMarkdown,
	resolveComposeSendTarget,
	retargetComposeDraft,
	setComposeDraftUiState,
	type ComposeDraft,
	type ComposeDraftTarget,
	type ComposeSendRequest,
	type DirectNudgeComposeTarget,
} from './compose-draft-store';
import { MarkdownComposer } from './markdown-composer';

export type NudgeRecipientLiveness = 'active' | 'idle' | 'offline';
export type FloatingNudgeComposerPlacement = 'floating' | 'pane-bottom';

export interface ComposeThreadOption {
	readonly threadId: string;
	readonly threadLabel: string;
}

/** The caller's view of the latest send; `operationId` ties a result to the draft's pending write. */
export type ComposeSendStatus =
	| { readonly kind: 'idle' }
	| { readonly kind: 'sending'; readonly operationId: string }
	| {
			readonly kind: 'failed';
			readonly operationId: string;
			readonly failure: 'refused' | 'uncertain' | 'network';
			readonly message: string;
	  };

export interface FloatingNudgeComposerProps {
	readonly draft: ComposeDraft;
	/** Every draft change (text, target, open/minimized, pending write); the caller persists it. */
	readonly onDraftChange: (draft: ComposeDraft) => void;
	/** Called after `onDraftChange` has recorded the pending write the request carries. */
	readonly onSend: (request: ComposeSendRequest) => void;
	readonly onDiscard: () => void;
	/** Liveness of a direct nudge's recipient session; unknown when absent. */
	readonly recipientLiveness?: NudgeRecipientLiveness;
	/** Threads a board post can go to in the draft's workspace. */
	readonly availableThreads?: readonly ComposeThreadOption[];
	readonly sendStatus?: ComposeSendStatus;
	/** Floating overlay (default) or in-flow desktop workbench bottom island (`pane-bottom`). */
	readonly placement?: FloatingNudgeComposerPlacement | undefined;
	/**
	 * Mints the idempotency key for a new send. Must return a UUIDv7 (Switchboard IDs are v7 only,
	 * S12), so the caller injects its platform's generator; there is deliberately no default.
	 */
	readonly createOperationId: () => string;
}

const IDLE_SEND_STATUS: ComposeSendStatus = { kind: 'idle' };
const NO_THREADS: readonly ComposeThreadOption[] = [];
const SEND_SHORTCUT_KEYS = [{ kind: 'mod' }, { kind: 'enter' }] as const;

const SEND_FAILURE_TITLES: Readonly<Record<'refused' | 'uncertain' | 'network', string>> = {
	refused: 'Not delivered',
	uncertain: 'Delivery not confirmed',
	network: 'Could not reach Switchboard',
};

const SEND_FAILURE_DRAFT_NOTES: Readonly<Record<'refused' | 'uncertain' | 'network', string>> = {
	refused: 'Your draft is kept.',
	uncertain: 'Your draft is kept; sending again repeats the same request.',
	network: 'Your draft is kept; sending again repeats the same request.',
};

function describeTarget(target: ComposeDraftTarget): {
	readonly title: string;
	readonly subtitle: string;
} {
	switch (target.kind) {
		case 'directNudge':
			return {
				title: `Nudge · ${target.recipientLabel}`,
				subtitle: `${target.machineLabel} · ${target.workspaceLabel}`,
			};
		case 'boardThread':
			return {
				title: 'Reply on Board',
				subtitle: `${target.workspaceLabel} · ${target.threadLabel ?? 'Select a thread'}`,
			};
		default:
			return target satisfies never;
	}
}

/** The board thread the nudge came from, or the workspace board with no thread chosen yet. */
function boardTargetForNudge(target: DirectNudgeComposeTarget): ComposeDraftTarget {
	return {
		kind: 'boardThread',
		workspaceId: target.workspaceId,
		workspaceLabel: target.workspaceLabel,
		threadId: target.sourceThreadId,
		threadLabel: target.sourceThreadLabel,
	};
}

function MinimizedComposePill(props: {
	readonly title: string;
	readonly hasDraftText: boolean;
	readonly placement: FloatingNudgeComposerPlacement;
	readonly onExpand: () => void;
	readonly onDiscard: () => void;
}): ReactElement {
	const docked = props.placement === 'pane-bottom';
	return (
		<div
			data-sb-compose-state="minimized"
			data-sb-compose-placement={props.placement}
			className={
				docked
					? 'flex min-w-0 items-center gap-1 rounded-wb-pane border border-wb-border bg-wb-pane px-3 py-1.5'
					: 'fixed inset-x-3 sb-phone-above-tab-bar z-40 flex min-w-0 items-center gap-1 rounded-full border border-border bg-card py-1 pr-1 pl-1 shadow-xl sm:inset-x-auto sm:right-4 sm:bottom-4'
			}
		>
			{/* A raw button: unlike <Button> it may shrink, so a long title truncates in the pill. */}
			<button
				type="button"
				aria-expanded={false}
				aria-label={`Expand composer: ${props.title}`}
				className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-full px-2.5 text-left text-xs font-medium text-foreground outline-none transition duration-100 active:bg-control-active active:scale-99 motion-reduce:active:scale-100 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
				onClick={props.onExpand}
			>
				<MessageSquareIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
				<span className="min-w-0 truncate">{props.title}</span>
				{props.hasDraftText ? (
					<Badge variant="composer" data-sb-draft-indicator="">
						Draft
					</Badge>
				) : null}
			</button>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				shape="pill"
				aria-label="Discard draft"
				onClick={props.onDiscard}
			>
				<XIcon aria-hidden="true" />
			</Button>
		</div>
	);
}

/**
 * Floating composer for a direct nudge to an agent session or a reply on a board thread.
 * Draft state lives with the caller (persisted through the compose draft store); this component
 * moves it through the store's transitions and never sends on its own: a person always presses
 * Send. A nudge to an offline agent is blocked and offered as a board post instead.
 */
export function FloatingNudgeComposer({
	draft,
	onDraftChange,
	onSend,
	onDiscard,
	recipientLiveness,
	availableThreads = NO_THREADS,
	sendStatus = IDLE_SEND_STATUS,
	placement = 'floating',
	createOperationId,
}: FloatingNudgeComposerProps): ReactElement {
	const docked = placement === 'pane-bottom';
	const { target } = draft;
	const { title, subtitle } = describeTarget(target);
	const presence =
		recipientLiveness === undefined ? undefined : resolveLivenessTone(recipientLiveness);
	const recipientOffline = target.kind === 'directNudge' && recipientLiveness === 'offline';
	const sending = sendStatus.kind === 'sending';
	const canSend =
		draft.markdown.trim() !== '' &&
		!sending &&
		!recipientOffline &&
		resolveComposeSendTarget(target) !== null;
	// A failure belongs to the write the draft still waits on; an edit or retarget retires it.
	const visibleFailure =
		sendStatus.kind === 'failed' && sendStatus.operationId === draft.pendingWrite?.operationId
			? sendStatus
			: null;

	const send = (): void => {
		if (!canSend) return;
		const started = beginComposeDraftSend(draft, createOperationId);
		if (started === null) return;
		if (started.draft !== draft) onDraftChange(started.draft);
		onSend(started.request);
	};

	const threadOptions = availableThreads.map((thread) => ({
		value: thread.threadId,
		label: thread.threadLabel,
	}));

	const selectBoardThread = (threadId: string): void => {
		if (target.kind !== 'boardThread') return;
		const chosen = availableThreads.find((thread) => thread.threadId === threadId);
		if (chosen === undefined) return;
		onDraftChange(
			retargetComposeDraft(draft, {
				...target,
				threadId: chosen.threadId,
				threadLabel: chosen.threadLabel,
			}),
		);
	};

	if (draft.uiState === 'minimized') {
		return (
			<MinimizedComposePill
				title={target.kind === 'directNudge' ? title : subtitle}
				hasDraftText={draft.markdown.trim() !== ''}
				placement={placement}
				onExpand={(): void => {
					onDraftChange(setComposeDraftUiState(draft, 'open'));
				}}
				onDiscard={onDiscard}
			/>
		);
	}

	return (
		<section
			aria-label={title}
			data-sb-compose-state="open"
			data-sb-compose-placement={placement}
			className={
				docked
					? 'flex min-w-0 flex-col gap-3 rounded-wb-pane border border-wb-border bg-wb-pane p-3 shadow-sm'
					: 'fixed inset-x-0 bottom-0 sb-phone-sheet-safe-area sb-phone-sheet-max-h overflow-y-auto md:max-h-none z-40 flex flex-col gap-3 rounded-t-lg border border-border bg-card p-3 shadow-xl md:inset-x-auto md:right-4 md:bottom-4 md:w-md md:rounded-lg'
			}
		>
			<header
				className={docked ? 'flex min-w-0 items-center gap-2' : 'flex min-w-0 items-start gap-2'}
			>
				{docked ? (
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
						{target.kind === 'boardThread' ? (
							<>
								<h2 className="shrink-0 text-sm font-semibold text-foreground">{title}</h2>
								<span aria-hidden="true" className="shrink-0 text-faint-foreground">
									·
								</span>
								<span className="shrink-0 font-mono text-muted-foreground">
									{target.workspaceLabel}
								</span>
								{target.threadId !== null ? (
									<>
										<span aria-hidden="true" className="shrink-0 text-faint-foreground">
											·
										</span>
										<span className="min-w-0 text-foreground wrap-anywhere">
											{target.threadLabel ?? target.threadId}
										</span>
									</>
								) : availableThreads.length > 0 ? (
									<FilterPicker
										label={target.threadLabel ?? 'Select a thread'}
										ariaLabel="Choose a board thread"
										align="start"
										triggerWidth="wide"
										value=""
										options={threadOptions}
										onValueChange={selectBoardThread}
									/>
								) : (
									<>
										<span aria-hidden="true" className="shrink-0 text-faint-foreground">
											·
										</span>
										<span className="text-muted-foreground">Select a thread</span>
									</>
								)}
							</>
						) : (
							<>
								<h2 className="min-w-0 truncate text-sm font-semibold text-foreground">{title}</h2>
								{presence !== undefined ? (
									<StatusBadge tone={presence.tone} dot={presence.dot}>
										{presence.label}
									</StatusBadge>
								) : null}
								<span aria-hidden="true" className="shrink-0 text-faint-foreground">
									·
								</span>
								<span className="min-w-0 truncate text-muted-foreground">{subtitle}</span>
							</>
						)}
					</div>
				) : (
					<div className="min-w-0 flex-1">
						<div className="flex min-w-0 items-center gap-2">
							<h2 className="min-w-0 truncate text-sm font-semibold text-foreground">{title}</h2>
							{target.kind === 'directNudge' && presence !== undefined ? (
								<StatusBadge tone={presence.tone} dot={presence.dot}>
									{presence.label}
								</StatusBadge>
							) : null}
						</div>
						<p className="truncate text-xs text-muted-foreground">{subtitle}</p>
					</div>
				)}
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label="Minimize composer"
					onClick={(): void => {
						onDraftChange(setComposeDraftUiState(draft, 'minimized'));
					}}
				>
					<MinusIcon aria-hidden="true" />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label="Discard draft"
					onClick={onDiscard}
				>
					<XIcon aria-hidden="true" />
				</Button>
			</header>

			{target.kind === 'directNudge' && recipientOffline ? (
				<Alert variant="warning" data-sb-offline-guard="">
					<div className="flex min-w-0 flex-1 flex-col gap-2">
						<div>
							<AlertTitle>{target.recipientLabel} is offline</AlertTitle>
							<AlertDescription>
								A direct nudge can't be delivered while the agent is offline. Your text is kept.
							</AlertDescription>
						</div>
						<div>
							<Button
								type="button"
								variant="secondary"
								size="sm"
								onClick={(): void => {
									onDraftChange(retargetComposeDraft(draft, boardTargetForNudge(target)));
								}}
							>
								<MessageSquareIcon className="size-3.5" aria-hidden="true" />
								Switch to board post
							</Button>
						</div>
					</div>
				</Alert>
			) : null}

			{!docked && target.kind === 'boardThread' && availableThreads.length > 0 ? (
				<div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
					<span>Thread</span>
					<FilterPicker
						label={target.threadLabel ?? 'Select a thread'}
						ariaLabel="Choose a board thread"
						value={target.threadId ?? ''}
						options={threadOptions}
						onValueChange={selectBoardThread}
					/>
				</div>
			) : null}

			<MarkdownComposer
				value={draft.markdown}
				ariaLabel={target.kind === 'directNudge' ? 'Nudge message' : 'Board reply'}
				placeholder={
					target.kind === 'directNudge'
						? `Message ${target.recipientLabel}…`
						: 'Write a reply in Markdown…'
				}
				autoFocus
				onChange={(markdown): void => {
					onDraftChange(editComposeDraftMarkdown(draft, markdown));
				}}
				onSubmit={send}
			/>

			{visibleFailure === null ? null : (
				<Alert variant="destructive" data-sb-send-failure={visibleFailure.failure}>
					<div className="min-w-0">
						<AlertTitle>{SEND_FAILURE_TITLES[visibleFailure.failure]}</AlertTitle>
						<AlertDescription>
							{visibleFailure.message} {SEND_FAILURE_DRAFT_NOTES[visibleFailure.failure]}
						</AlertDescription>
					</div>
				</Alert>
			)}

			<footer className="flex items-center justify-end gap-2">
				<Button
					type="button"
					size="sm"
					disabled={!canSend}
					aria-busy={sending}
					aria-keyshortcuts={!recipientOffline && !sending ? 'Meta+Enter Control+Enter' : undefined}
					shortcut={!recipientOffline && !sending ? SEND_SHORTCUT_KEYS : undefined}
					onClick={send}
				>
					{sending ? (
						<Spinner aria-label="Sending" />
					) : (
						<SendIcon className="size-3.5" aria-hidden="true" />
					)}
					{target.kind === 'directNudge' ? 'Send nudge' : 'Post to Board'}
				</Button>
			</footer>
		</section>
	);
}
