import {
	ChunkErrorBoundary,
	lazyChunk,
	Button,
	Skeleton,
	toast,
} from '@agent-collaboration/switchboard-ui';
import {
	createComposeDraft,
	createComposeDraftStore,
	editComposeDraftMarkdown,
	retargetComposeDraft,
	setComposeDraftUiState,
	type ComposeDraft,
	type ComposeDraftEnumerableStorage,
	type ComposeDraftStorage,
	type ComposeDraftStore,
	type ComposeDraftTarget,
	type ComposeSendRequest,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import type {
	FloatingNudgeComposer,
	FloatingNudgeComposerPlacement,
	FloatingNudgeComposerProps,
	ComposeSendStatus,
	ComposeThreadOption,
	NudgeRecipientLiveness,
} from '@agent-collaboration/switchboard-ui/composer';
import type { ShellComposeState } from '@agent-collaboration/switchboard-ui/shell';
import { XIcon } from 'lucide-react';
import {
	createContext,
	useContext,
	useRef,
	useState,
	useCallback,
	useMemo,
	Suspense,
	type ReactNode,
	type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';

import {
	createComposeRecipientStore,
	type ComposeRecipientStore,
} from '#sign-in-core/pages/islands/compose-recipient-store';
import type { ComposeRequestSender } from '#sign-in-core/pages/islands/person-link-compose-sender';

import { usableLocalStorage } from './browser-storage';
import { usePublishedValue } from './island-subscriptions';

let loadedComposer: typeof FloatingNudgeComposer | null = null;
async function loadComposer(): Promise<{ default: typeof FloatingNudgeComposer }> {
	const module = await import('@agent-collaboration/switchboard-ui/composer');
	loadedComposer = module.FloatingNudgeComposer;
	void module.prefetchMarkdownComposer().catch(() => undefined);
	return { default: loadedComposer };
}
const LazyFloatingNudgeComposer = lazyChunk(loadComposer);

export function prefetchFloatingComposer(): void {
	if (!loadedComposer) void loadComposer().catch(() => undefined);
}

function FloatingComposerLoadingShell({
	target,
	placement,
	onDiscard,
	onShown,
}: {
	readonly target: ComposeDraftTarget;
	readonly placement: FloatingNudgeComposerPlacement;
	readonly onDiscard: () => void;
	/** Tells the shell this sheet covers its bottom edge; the returned cleanup says it left. */
	readonly onShown: (node: HTMLElement | null) => (() => void) | undefined;
}): ReactElement {
	const docked = placement === 'pane-bottom';
	const title =
		target.kind === 'boardThread' ? 'Reply on Board' : `Nudge · ${target.recipientLabel}`;
	const subtitle =
		target.kind === 'boardThread'
			? `${target.workspaceLabel} · ${target.threadLabel ?? 'Select a thread'}`
			: `${target.machineLabel} · ${target.workspaceLabel}`;
	return (
		<section
			ref={onShown}
			data-sb-compose-loading=""
			data-sb-compose-placement={placement}
			aria-label={title}
			aria-busy="true"
			className={
				docked
					? 'flex min-w-0 flex-col gap-3 rounded-wb-pane border border-wb-border bg-wb-pane p-3 shadow-sm'
					: 'fixed inset-x-0 bottom-0 sb-phone-sheet-safe-area sb-phone-sheet-max-h overflow-y-auto md:max-h-none z-40 flex flex-col gap-3 rounded-t-lg border border-border bg-card p-3 shadow-xl md:inset-x-auto md:right-4 md:bottom-4 md:w-md md:rounded-lg'
			}
		>
			<header className="flex min-w-0 items-start gap-2">
				<div className="min-w-0 flex-1">
					<h2 className="truncate text-sm font-semibold text-foreground">{title}</h2>
					<p className="truncate text-xs text-muted-foreground">{subtitle}</p>
				</div>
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
			<Skeleton size="block" />
		</section>
	);
}

function DraftComposer({
	onLoadingShown,
	...props
}: FloatingNudgeComposerProps & {
	readonly onLoadingShown: (node: HTMLElement | null) => (() => void) | undefined;
}): ReactElement {
	// Keep the same component type through edits. Switching from lazy to direct after
	// the first keystroke would remount the editor and lose its selection.
	const [LoadedComposer] = useState(() => loadedComposer);
	if (LoadedComposer) return <LoadedComposer {...props} />;
	return (
		<ChunkErrorBoundary onRetry={LazyFloatingNudgeComposer.retry}>
			<Suspense
				fallback={
					<FloatingComposerLoadingShell
						target={props.draft.target}
						placement={props.placement ?? 'floating'}
						onDiscard={props.onDiscard}
						onShown={onLoadingShown}
					/>
				}
			>
				<LazyFloatingNudgeComposer {...props} />
			</Suspense>
		</ChunkErrorBoundary>
	);
}

/** Opens (or refocuses) the shell's composer on a Board thread or an agent session. */
export interface OpenComposeRequest {
	readonly target: ComposeDraftTarget;
	/** Liveness of a nudge's recipient, as the opening page last read it. */
	readonly recipientLiveness?: NudgeRecipientLiveness;
	/** The workspace's threads a Board post may go to. */
	readonly availableThreads?: readonly ComposeThreadOption[];
	/**
	 * Proposed text (a confirmed ⌘K proposal). It fills an empty draft; text already written is kept
	 * and the proposal follows it, so opening never loses a draft. Nothing is sent until the person
	 * presses Send.
	 */
	readonly markdown?: string;
}

/** The last Board post central confirmed from this composer; a page showing it refreshes. */
export interface ConfirmedBoardPost {
	readonly workspaceId: string;
	readonly threadId: string;
	readonly operationId: string;
}

export interface ComposeNudgeControls {
	readonly openComposer: (request: OpenComposeRequest) => void;
	/** Null until a Board post is confirmed; each confirmation carries its own operation ID. */
	readonly lastConfirmedBoardPost: ConfirmedBoardPost | null;
	/** Registers or clears a desktop bottom-pane portal host for the composer island. */
	readonly setBottomSlot: (element: HTMLElement | null) => void;
}

const ComposeNudgeContext = createContext<ComposeNudgeControls | null>(null);

/** The shell's composer controls; null outside `LiveSwitchboardShell`, where no composer exists. */
export function useComposeNudge(): ComposeNudgeControls | null {
	return useContext(ComposeNudgeContext);
}

/** `window.localStorage`, or null where the browser denies it (private modes, no `window`). */
export function browserLocalStorage(): ComposeDraftEnumerableStorage | null {
	return usableLocalStorage();
}

/** A page-lifetime stand-in when the browser offers no local storage: drafts last until reload. */
function memoryComposeDraftStorage(): ComposeDraftStorage {
	const items = new Map<string, string>();
	return {
		getItem: (key): string | null => items.get(key) ?? null,
		setItem: (key, value): void => {
			items.set(key, value);
		},
		removeItem: (key): void => {
			items.delete(key);
		},
	};
}

function openedDraft(existing: ComposeDraft | null, request: OpenComposeRequest): ComposeDraft {
	const base =
		existing === null
			? createComposeDraft(request.target)
			: setComposeDraftUiState(retargetComposeDraft(existing, request.target), 'open');
	const proposed = request.markdown?.trim() ?? '';
	if (proposed === '') return base;
	const written = base.markdown.trim();
	return editComposeDraftMarkdown(
		base,
		written === '' ? proposed : `${base.markdown.trimEnd()}\n\n${proposed}`,
	);
}

interface RecipientContext {
	readonly recipientLiveness?: NudgeRecipientLiveness;
	readonly availableThreads?: readonly ComposeThreadOption[];
}

const IDLE: ComposeSendStatus = { kind: 'idle' };
const noSenderMessage = 'Sending is not available on this page. Your draft is kept.';

/**
 * Holds this person's draft across pages in the active organization. It is restored from local
 * storage after mount, persisted on every change, and cleared on sign-out or when central confirms the very
 * operation the draft still waits on. A failed or unanswered send keeps the draft and its pending
 * operation ID, so Send repeats the same request.
 */
export function LiveComposeNudgeHost(props: {
	readonly personId: string;
	readonly organizationId: string;
	readonly storage: ComposeDraftStorage | null;
	readonly sendComposeRequest: ComposeRequestSender | null;
	readonly createOperationId: () => string;
	/** The shell makes room for the composer; it hears each change, starting with the restored draft. */
	readonly onComposeStateChange?: (state: ShellComposeState) => void;
	readonly children?: ReactNode;
}): ReactElement {
	const { sendComposeRequest, createOperationId } = props;
	// The shell remounts both stores whenever the person or organization changes.
	const [{ store, recipientStore }] = useState(
		(): { readonly store: ComposeDraftStore; readonly recipientStore: ComposeRecipientStore } => {
			const storage = props.storage ?? memoryComposeDraftStorage();
			return {
				store: createComposeDraftStore({
					storage,
					personId: props.personId,
					organizationId: props.organizationId,
				}),
				recipientStore: createComposeRecipientStore({
					personId: props.personId,
					storage,
					organizationId: props.organizationId,
				}),
			};
		},
	);
	const [draft, setDraft] = useState<ComposeDraft | null>(() => store.load());
	// A restored draft keeps the liveness its opening page read, so an offline guard survives reload.
	const [recipient, setRecipient] = useState<RecipientContext>(() => {
		const restoredLiveness = draft === null ? undefined : recipientStore.loadFor(draft.target);
		return restoredLiveness === undefined ? {} : { recipientLiveness: restoredLiveness };
	});
	const [sendStatus, setSendStatus] = useState<ComposeSendStatus>(IDLE);
	const [lastConfirmedBoardPost, setLastConfirmedBoardPost] = useState<ConfirmedBoardPost | null>(
		null,
	);
	const [bottomSlot, setBottomSlotState] = useState<HTMLElement | null>(null);
	const [stableHost] = useState<HTMLDivElement | null>(() => {
		if (typeof document === 'undefined') return null;
		const element = document.createElement('div');
		element.className = 'contents';
		element.dataset.sbComposeHost = '';
		return element;
	});
	const hostRef = useRef<{
		anchor: HTMLDivElement | null;
		slot: HTMLElement | null;
		open: boolean;
	}>({ anchor: null, slot: null, open: draft !== null });

	const syncStableHost = useCallback(
		(open: boolean): void => {
			hostRef.current.open = open;
			if (stableHost === null) return;
			const target = open
				? (hostRef.current.slot ?? hostRef.current.anchor)
				: hostRef.current.anchor;
			if (target === null || stableHost.parentNode === target) return;
			const active = document.activeElement;
			const focused = active instanceof HTMLElement && stableHost.contains(active) ? active : null;
			target.appendChild(stableHost);
			focused?.focus({ preventScroll: true });
		},
		[stableHost],
	);

	const floatingAnchorCallback = useCallback(
		(node: HTMLDivElement | null): (() => void) | undefined => {
			hostRef.current.anchor = node;
			if (node === null) return undefined;
			syncStableHost(hostRef.current.open);
			return (): void => {
				hostRef.current.anchor = null;
				if (stableHost !== null && stableHost.parentNode === node) stableHost.remove();
			};
		},
		[stableHost, syncStableHost],
	);

	const registerBottomSlot = useCallback(
		(slot: HTMLElement | null): void => {
			hostRef.current.slot = slot;
			syncStableHost(hostRef.current.open);
			setBottomSlotState(slot);
		},
		[syncStableHost],
	);

	// While its code loads, even a minimized draft shows as the full loading sheet.
	const [loadingShown, setLoadingShown] = useState(false);
	const watchLoadingShell = useCallback((node: HTMLElement | null): (() => void) | undefined => {
		if (node === null) return undefined;
		setLoadingShown(true);
		return (): void => setLoadingShown(false);
	}, []);
	const composeState: ShellComposeState =
		draft === null ? 'closed' : loadingShown ? 'open' : draft.uiState;
	usePublishedValue(composeState, props.onComposeStateChange);

	const changeDraft = useCallback(
		(next: ComposeDraft): void => {
			store.save(next);
			setDraft(next);
		},
		[store],
	);

	const controls = useMemo(
		(): ComposeNudgeControls => ({
			openComposer: (request): void => {
				const next = openedDraft(store.load(), request);
				store.save(next);
				recipientStore.save(next.target, request.recipientLiveness);
				syncStableHost(true);
				setDraft(next);
				setRecipient({
					...(request.recipientLiveness === undefined
						? {}
						: { recipientLiveness: request.recipientLiveness }),
					...(request.availableThreads === undefined
						? {}
						: { availableThreads: request.availableThreads }),
				});
			},
			lastConfirmedBoardPost,
			setBottomSlot: registerBottomSlot,
		}),
		[store, recipientStore, lastConfirmedBoardPost, registerBottomSlot, syncStableHost],
	);

	const discard = useCallback((): void => {
		store.clear();
		recipientStore.clear();
		syncStableHost(false);
		setDraft(null);
		setRecipient({});
		setSendStatus(IDLE);
	}, [store, recipientStore, syncStableHost]);

	const send = useCallback(
		(request: ComposeSendRequest): void => {
			if (sendComposeRequest === null) {
				setSendStatus({
					kind: 'failed',
					operationId: request.operationId,
					failure: 'network',
					message: noSenderMessage,
				});
				return;
			}
			setSendStatus({ kind: 'sending', operationId: request.operationId });
			void sendComposeRequest(request)
				.catch((): Awaited<ReturnType<ComposeRequestSender>> => ({
					kind: 'failed',
					failure: 'uncertain',
					message: 'Switchboard did not confirm it. Sending again repeats the same request.',
				}))
				.then((result): void => {
					if (result.kind === 'failed') {
						setSendStatus({
							kind: 'failed',
							operationId: request.operationId,
							failure: result.failure,
							message: result.message,
						});
						return;
					}
					// Storage holds the latest text: an edit made in flight survives the confirmation.
					const remaining = store.confirmSend(request.operationId);
					if (remaining === null) {
						recipientStore.clear();
						syncStableHost(false);
					}
					setDraft(remaining);
					setSendStatus(IDLE);
					if (request.target.kind === 'boardThread') {
						setLastConfirmedBoardPost({
							workspaceId: request.target.workspaceId,
							threadId: request.target.threadId,
							operationId: request.operationId,
						});
					}
					toast.success(
						request.target.kind === 'directNudge' ? 'Nudge delivered' : 'Posted to Board',
					);
				});
		},
		[sendComposeRequest, store, recipientStore, syncStableHost],
	);

	const placement: FloatingNudgeComposerPlacement =
		bottomSlot !== null ? 'pane-bottom' : 'floating';
	const composerElement =
		draft === null ? null : (
			<DraftComposer
				onLoadingShown={watchLoadingShell}
				draft={draft}
				onDraftChange={changeDraft}
				onSend={send}
				onDiscard={discard}
				sendStatus={sendStatus}
				placement={placement}
				createOperationId={createOperationId}
				{...(recipient.recipientLiveness === undefined
					? {}
					: { recipientLiveness: recipient.recipientLiveness })}
				{...(recipient.availableThreads === undefined
					? {}
					: { availableThreads: recipient.availableThreads })}
			/>
		);

	return (
		<ComposeNudgeContext.Provider value={controls}>
			{props.children}
			<div ref={floatingAnchorCallback} className="contents" />
			{composerElement === null
				? null
				: stableHost !== null
					? createPortal(composerElement, stableHost)
					: composerElement}
		</ComposeNudgeContext.Provider>
	);
}
