import { toast } from '@agent-collaboration/switchboard-ui';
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
	ComposeSendStatus,
	ComposeThreadOption,
	NudgeRecipientLiveness,
} from '@agent-collaboration/switchboard-ui/markdown';
import {
	lazy,
	createContext,
	useContext,
	useState,
	useCallback,
	useMemo,
	Suspense,
	type ReactNode,
	type ReactElement,
} from 'react';

import {
	createComposeRecipientStore,
	type ComposeRecipientStore,
} from '#sign-in-core/pages/islands/compose-recipient-store';
import type { ComposeRequestSender } from '#sign-in-core/pages/islands/person-link-compose-sender';

import { usableLocalStorage } from './browser-storage';

/**
 * The Markdown entry (MarkdownView, the floating composer and, behind its own `lazy`, TipTap)
 * loads only once a draft exists: a page with no draft, such as a first visit to `/approvals`,
 * never fetches it.
 */
const LazyFloatingNudgeComposer = lazy(async () => {
	const markdown = await import('@agent-collaboration/switchboard-ui/markdown');
	return { default: markdown.FloatingNudgeComposer };
});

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
		}),
		[store, recipientStore, lastConfirmedBoardPost],
	);

	const discard = useCallback((): void => {
		store.clear();
		recipientStore.clear();
		setDraft(null);
		setRecipient({});
		setSendStatus(IDLE);
	}, [store, recipientStore]);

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
					if (remaining === null) recipientStore.clear();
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
		[sendComposeRequest, store, recipientStore],
	);

	return (
		<ComposeNudgeContext.Provider value={controls}>
			{props.children}
			{draft === null ? null : (
				<Suspense fallback={null}>
					<LazyFloatingNudgeComposer
						draft={draft}
						onDraftChange={changeDraft}
						onSend={send}
						onDiscard={discard}
						sendStatus={sendStatus}
						createOperationId={createOperationId}
						{...(recipient.recipientLiveness === undefined
							? {}
							: { recipientLiveness: recipient.recipientLiveness })}
						{...(recipient.availableThreads === undefined
							? {}
							: { availableThreads: recipient.availableThreads })}
					/>
				</Suspense>
			)}
		</ComposeNudgeContext.Provider>
	);
}
