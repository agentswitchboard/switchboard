import { switchboardCardDeclarationRegistry } from '@agent-collaboration/switchboard-auth-ui/catalog';
import type {
	KnownPasskeySummary,
	KnownWorkspaceSummary,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	agentTaskConflictMessage,
	createAgentSurfacePlacementStore,
	createAgentTaskMemory,
	createAgentTaskStore,
	formatFoldedTaskLine,
	type AgentSurfaceEnumerableStorage,
	type AgentSurfacePlacement,
	type AgentTask,
	type AgentTaskMemory,
	type TaskWriteOutcome,
} from '@agent-collaboration/switchboard-genui';
import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import {
	Button,
	useWorkbenchTier,
	type AgentSurfaceAnnouncement,
	type AgentSurfaceLocation,
	type WorkbenchTier,
} from '@agent-collaboration/switchboard-ui';
import {
	AgentSurfaceFrame,
	AgentSurfaceSlotAnchor,
	useAgentSurfacePortalNode,
} from '@agent-collaboration/switchboard-ui/ui/agent-surface';
import { DestructiveConfirmDialog } from '@agent-collaboration/switchboard-ui/ui/destructive-confirm-dialog';
import { CheckCircle2Icon, Trash2Icon, FolderPlusIcon, ShieldIcon } from 'lucide-react';
import {
	Suspense,
	useState,
	useRef,
	useCallback,
	useSyncExternalStore,
	useMemo,
	type RefObject,
	type ReactNode,
	type ReactElement,
} from 'react';
import { createPortal, flushSync } from 'react-dom';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import type { AgentAskTransport } from '#sign-in-core/pages/islands/agent-surface/agent-ask-transport';
import {
	matchAgentLocalHits,
	resolveAgentEnterDefault,
} from '#sign-in-core/pages/islands/agent-surface/agent-local-matches';
import {
	browserAgentSurfaceStorage,
	editDraftField,
	resolveWriteOutcome,
	restoreScopeTask,
	useAgentExchange,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-lifecycle';
import {
	AgentSurfaceAskInput,
	agentSectionCallbacks,
	AgentSurfaceExchange,
	AgentSurfaceTaskActions,
	AgentSurfaceTaskCard,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-panels';
import {
	defaultAgentNavigate,
	defaultCreateAgentId,
	firstVisibleAgentTrigger,
	hasOpenDialog,
	isInsideAgentSurface,
	resolveAgentSurfaceSlots,
	type AgentSurfaceShellSlots,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-slots';
import {
	AgentSurfaceWorkbenchBridgeProvider,
	type AgentSurfaceWorkbenchSlots,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';

import { usePublishedValue, noSnapshot } from '../island-subscriptions';
import { type AgentLocalMatch } from './agent-local-search';
import { useAgentCommit, type AgentCommitPorts } from './agent-surface-commit';
import { usePublishedAgentLocation } from './use-agent-location';

const DeferredAgentDetailDrawer = lazyChunk(() => import('./deferred-agent-detail-drawer'));

export interface AgentSurfaceHostProps extends AgentCommitPorts {
	readonly initialOpen?: boolean;
	readonly initialInputText?: string;
	readonly bootInputRef?: RefObject<HTMLInputElement | null>;
	readonly onBootShellRetired?: () => void;
	readonly takeInitialSubmit?: () => string | null;
	readonly initialOpener?: HTMLElement | null;
	readonly workbenchPageShowing?: boolean;
	readonly onShellSlotsChange?: (slots: AgentSurfaceShellSlots) => void;
	readonly onWorkbenchSlotsChange?: (slots: AgentSurfaceWorkbenchSlots) => void;
	readonly onMemoryReady?: (memory: AgentTaskMemory) => void;
	readonly navigation: SignedInNavigationState;
	/** Sends one ask to the agent (DEL-AS-3 supplies the compose-route transport). */
	readonly onSendAsk?: AgentAskTransport;
	/** Where the surface placement is kept; defaults to `window.localStorage`. Tasks never are. */
	readonly storage?: AgentSurfaceEnumerableStorage | null;
	/**
	 * Where tasks live for the page's life (in memory only, D20); defaults to the host's own. Pass
	 * one to share it with sign-out clearing.
	 */
	readonly taskMemory?: AgentTaskMemory;
	readonly knownWorkspaces?: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys?: readonly KnownPasskeySummary[];
	/** Goes to another page; defaults to `location.assign`. */
	readonly onNavigate?: (href: string) => void;
	/** Whether a draft's target still exists; a missing one shows "No longer available". */
	readonly isTargetAvailable?: (targetRef: string) => boolean;
	readonly cardTitleFor?: (cardKind: string) => string;
	readonly fieldLabelFor?: (cardKind: string, fieldId: string) => string;
	/** Mints task and turn ids; defaults to the browser's UUIDv7. */
	readonly createId?: () => string;
	/** Fixes the viewport tier (tests); omitted, the viewport decides. */
	readonly forcedTier?: WorkbenchTier;
	/** Renders the shell with the surface's slots (the shell sits inside the host). */
	readonly children?: (slots: AgentSurfaceShellSlots) => ReactNode;
}

/**
 * The agent surface's host (M1, M4). It owns where the surface sits per person and organization,
 * ⌘K and Escape, the instant local matches, sending asks and the task they start (through the
 * in-memory task store), and places one `AgentSurfaceFrame` in the shell's pane, dock or floating
 * slot, or a Workbench page's reader or docked override.
 *
 * The task memory outlives each scope; scopes are keyed by person and organization (as
 * `LiveComposeNudgeHost` is keyed by organization), so another organization starts a fresh scope,
 * leaving one retires its answer in flight, and coming back finds its task folded (R7).
 */
export function AgentSurfaceHost(props: AgentSurfaceHostProps): ReactElement {
	const [ownTaskMemory] = useState(createAgentTaskMemory);
	const taskMemory = props.taskMemory ?? ownTaskMemory;
	const { onMemoryReady } = props;
	usePublishedValue(taskMemory, onMemoryReady);
	const scopeKey = `${props.navigation.personId ?? 'anon'}:${props.navigation.activeOrganization.organizationId}`;
	return <AgentSurfaceHostScope key={scopeKey} {...props} taskMemory={taskMemory} />;
}

/** One person's agent surface in one organization, for as long as both stay the same. */
function AgentSurfaceHostScope(
	props: AgentSurfaceHostProps & { readonly taskMemory: AgentTaskMemory },
): ReactElement {
	const { navigation, onSendAsk, taskMemory } = props;
	const publishedLocation = usePublishedAgentLocation();
	const organizationId = navigation.activeOrganization.organizationId;
	const personId = navigation.personId;
	const createId = props.createId ?? defaultCreateAgentId;
	const navigate = props.onNavigate ?? defaultAgentNavigate;
	const cardTitleFor =
		props.cardTitleFor ??
		((kind: string): string => switchboardCardDeclarationRegistry.get(kind)?.title ?? 'Draft');
	const fieldLabelFor = props.fieldLabelFor;

	// Without a person id the placement cannot be keyed per person, so it is not stored either.
	const [stores] = useState(() => {
		const storage =
			personId === undefined
				? null
				: props.storage === undefined
					? browserAgentSurfaceStorage()
					: props.storage;
		const keyedPersonId = personId ?? 'anon';
		return {
			placement: createAgentSurfacePlacementStore({
				storage,
				personId: keyedPersonId,
				organizationId,
			}),
			task: createAgentTaskStore({ memory: taskMemory, personId: keyedPersonId, organizationId }),
		};
	});
	const [initialTask] = useState(() => restoreScopeTask(stores.task, props.isTargetAvailable));

	const [placement, setPlacement] = useState<AgentSurfacePlacement>(() => ({
		...stores.placement.load(),
		openness: props.initialOpen ? 'open' : 'folded',
	}));
	const [task, setTaskState] = useState<AgentTask | null>(initialTask);
	const [confirmDiscardDraftOpen, setConfirmDiscardDraftOpen] = useState(false);
	if (confirmDiscardDraftOpen && !task?.draft) setConfirmDiscardDraftOpen(false);
	const [inputText, setInputText] = useState(props.initialInputText ?? '');
	const [skipOpenAnimation, setSkipOpenAnimation] = useState(
		props.initialOpen === true && props.bootInputRef !== undefined,
	);
	const [selectedMatchIndex, setSelectedMatchIndex] = useState<number | null>(null);

	const [notice, setNotice] = useState<string | null>(null);
	const [announcement, setAnnouncement] = useState<AgentSurfaceAnnouncement | null>(null);
	const [workbenchPages, setWorkbenchPages] = useState(0);

	const taskRef = useRef<AgentTask | null>(initialTask);

	const openerRef = useRef<HTMLElement | null>(props.initialOpener ?? null);
	const commandTriggerRef = useRef<HTMLButtonElement | null>(null);
	const portalNode = useAgentSurfacePortalNode();
	const tier = useWorkbenchTier(props.forcedTier);

	const setTask = useCallback((next: AgentTask | null): void => {
		taskRef.current = next;
		setTaskState(next);
	}, []);

	const announce = useCallback((text: string): void => {
		setAnnouncement((previous) => ({ id: (previous?.id ?? 0) + 1, text }));
	}, []);

	/** Shows what one write left: the written task, the newer task that won, or no task. */
	const applyWrite = useCallback(
		(outcome: TaskWriteOutcome): void => {
			const resolution = resolveWriteOutcome(outcome);
			if (resolution.kind === 'ended') {
				setTask(null);
				return;
			}
			setTask(resolution.task);
			setNotice(resolution.updatedElsewhere ? agentTaskConflictMessage : null);
			if (resolution.updatedElsewhere) announce(agentTaskConflictMessage);
		},
		[announce, setTask],
	);

	const updatePlacement = useCallback(
		(change: Partial<AgentSurfacePlacement>): void => {
			setPlacement((current) => {
				const next = { ...current, ...change };
				stores.placement.save(next);
				return next;
			});
		},
		[stores],
	);

	const openSurface = useCallback(
		(opener: Element | null): void => {
			// Opened from the surface's own folded line, focus later returns to the trigger.
			openerRef.current =
				opener instanceof HTMLElement &&
				opener !== document.body &&
				!isInsideAgentSurface(opener, portalNode)
					? opener
					: null;
			updatePlacement({ openness: 'open' });
		},
		[portalNode, updatePlacement],
	);

	const foldSurface = useCallback((): void => {
		setSkipOpenAnimation(false);
		setSelectedMatchIndex(null);
		updatePlacement({ openness: 'folded' });
	}, [updatePlacement]);

	const returnFocusTarget = useCallback((): HTMLElement | null => {
		const opener = openerRef.current;
		if (opener !== null && opener.isConnected && opener.getClientRects().length > 0) return opener;
		const trigger = commandTriggerRef.current;
		if (trigger !== null && trigger.getClientRects().length > 0) return trigger;
		return firstVisibleAgentTrigger();
	}, []);

	// ⌘K / Ctrl+K opens and focuses the surface from anywhere; Escape folds it (R1, R3).
	const subscribeShortcuts = useCallback(() => {
		function handleKeyDown(event: KeyboardEvent): void {
			const isCommandK =
				(event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k';
			if (isCommandK) {
				event.preventDefault();
				event.stopPropagation();
				if (placement.openness === 'folded') {
					flushSync(() => openSurface(document.activeElement));
					return;
				}
				const input = portalNode?.querySelector('[data-agent-surface-autofocus]');
				if (input instanceof HTMLElement) input.focus({ preventScroll: tier === 'phone' });
				return;
			}
			if (event.key !== 'Escape' || event.defaultPrevented || placement.openness !== 'open') return;
			// A confirm dialog takes this Escape for itself; the surface stays open.
			if (hasOpenDialog()) return;
			const active = document.activeElement;
			const focusInPage =
				active !== null && active !== document.body && !isInsideAgentSurface(active, portalNode);
			if (focusInPage) return;
			event.preventDefault();
			foldSurface();
		}
		window.addEventListener('keydown', handleKeyDown, true);
		return (): void => window.removeEventListener('keydown', handleKeyDown, true);
	}, [placement.openness, portalNode, openSurface, foldSurface, tier]);
	useSyncExternalStore(subscribeShortcuts, noSnapshot, noSnapshot);

	// In the pane, or as the phone sheet, the surface sits over the item it is about to show.
	const coversPage = tier === 'phone' || placement.location === 'pane';
	const revealBoardTarget = coversPage ? foldSurface : undefined;
	const exchange = useAgentExchange({
		onRevealBoardTarget: revealBoardTarget,
		store: stores.task,
		taskRef,
		createId,
		navigation,
		transport: onSendAsk,
		applyWrite,
		announce,
		notice: setNotice,
		navigate,
		labelFor: fieldLabelFor,
	});
	function clearTaskOnly(): void {
		const current = taskRef.current;
		if (!current || current.state.kind === 'committing') return;
		exchange.retire();
		stores.task.endTask(current.taskId);
		setTask(null);
		setNotice(null);
		setInputText('');
		setSelectedMatchIndex(null);
	}
	function cancelTask(): void {
		if (taskRef.current?.state.kind === 'committing') return;
		clearTaskOnly();
		foldSurface();
	}
	const commit = useAgentCommit({
		ports: props,
		navigation,
		taskRef,
		store: stores.task,
		createId,
		applyWrite,
		notice: setNotice,
		navigate,
		finish: () => {
			const current = taskRef.current;
			if (!current) return;
			stores.task.endTask(current.taskId);
			exchange.retire();
			setTask(null);
			setNotice(null);
			announce(
				current.draft?.cardKind === 'createWorkspace' ? 'Workspace created' : 'Passkey removed',
			);
			foldSurface();
		},
	});
	function openWorkspaceDraft(): void {
		applyWrite(
			stores.task.startTask({
				taskId: createId(),
				state: { kind: 'ready' },
				turns: [],
				viewHandoff: null,
				draft: {
					cardKind: 'createWorkspace',
					targetRef: null,
					fields: {},
					phase: 'ready',
					preparedActionId: null,
					commitAttempt: null,
					lastCommitError: null,
				},
			}),
		);
	}

	function openDestination(href: '/approvals' | '/me'): void {
		foldSurface();
		navigate(href);
	}

	const { send } = exchange;
	const sendAsk = useCallback(
		(text: string): void => {
			if (send(text)) {
				setInputText('');
				setSelectedMatchIndex(null);
			}
		},
		[send],
	);

	const localSearch = publishedLocation?.localSearch;
	const { knownWorkspaces, knownPasskeys } = props;
	const matchText = useCallback(
		(text: string): readonly AgentLocalMatch[] =>
			matchAgentLocalHits(text, {
				navigation,
				knownWorkspaces: knownWorkspaces ?? [],
				knownPasskeys: knownPasskeys ?? [],
				localSearch,
			}),
		[navigation, knownWorkspaces, knownPasskeys, localSearch],
	);
	const chooseMatch = useCallback(
		(match: AgentLocalMatch): void => {
			setInputText('');
			setSelectedMatchIndex(null);
			if (coversPage) foldSurface();
			if (match.kind === 'navigate') navigate(match.href);
			else localSearch?.onSelectItem(match.itemKind, match.itemId);
		},
		[coversPage, foldSurface, navigate, localSearch],
	);
	/** Enter pressed before this host loaded follows the same rule as Enter in the input. */
	const submitTypedText = useCallback(
		(text: string): void => {
			const matches = matchText(text);
			const [first] = matches;
			const enterDefault = resolveAgentEnterDefault({
				text,
				matchCount: matches.length,
				replying: taskRef.current !== null,
			});
			if (enterDefault === 'open-first-match' && first !== undefined) chooseMatch(first);
			else if (enterDefault === 'ask' || enterDefault === 'reply') sendAsk(text);
		},
		[matchText, chooseMatch, sendAsk],
	);

	const { takeInitialSubmit } = props;
	const initialSubmitChecked = useRef(false);
	const subscribeInitialSubmit = useCallback(() => {
		if (!takeInitialSubmit || initialSubmitChecked.current) return () => {};
		let cancelled = false;
		queueMicrotask(() => {
			if (cancelled) return;
			initialSubmitChecked.current = true;
			const text = takeInitialSubmit();
			if (text?.trim()) submitTypedText(text);
		});
		return (): void => {
			cancelled = true;
		};
	}, [takeInitialSubmit, submitTypedText]);
	useSyncExternalStore(subscribeInitialSubmit, noSnapshot, noSnapshot);

	const editField = useCallback(
		(fieldId: string, value: string): void => {
			const current = taskRef.current;
			const edited = current === null ? null : editDraftField(current, fieldId, value);
			if (edited !== null) applyWrite(stores.task.saveTask(edited));
		},
		[applyWrite, stores],
	);

	const registerWorkbenchPage = useCallback((): (() => void) => {
		setWorkbenchPages((count) => count + 1);
		return (): void => setWorkbenchPages((count) => count - 1);
	}, []);

	const matches = useMemo(() => matchText(inputText), [matchText, inputText]);

	const location: AgentSurfaceLocation = placement.location;
	const folded = placement.openness === 'folded';
	const workbenchPageShowing = props.workbenchPageShowing ?? workbenchPages > 0;
	const slots = useMemo(
		() =>
			resolveAgentSurfaceSlots({
				anchor: <AgentSurfaceSlotAnchor node={portalNode} />,
				location,
				folded,
				tier,
				workbenchPageShowing,
			}),
		[portalNode, location, folded, tier, workbenchPageShowing],
	);
	const currentCardKind = task?.draft?.cardKind ?? null;
	// A waiting draft shows in the top bar as `Draft · <card title>` while the surface is folded
	// (Rule 2, D34); the shell hides the chip while the surface is open.
	const draftLabel =
		currentCardKind === null ? null : (cardTitleFor?.(currentCardKind) ?? currentCardKind);
	const shellSlots = useMemo(
		(): AgentSurfaceShellSlots => ({
			...slots.shell,
			agentOpen: !folded,
			commandTriggerRef,
			onOpenCommandBar: (): void => {
				if (folded) openSurface(commandTriggerRef.current ?? firstVisibleAgentTrigger());
				else foldSurface();
			},
			...(draftLabel === null
				? {}
				: {
						agentDraftLabel: draftLabel,
						onReopenAgentDraft: (): void => {
							openSurface(commandTriggerRef.current ?? firstVisibleAgentTrigger());
						},
					}),
		}),
		[slots.shell, folded, openSurface, foldSurface, draftLabel],
	);

	const { onShellSlotsChange, onWorkbenchSlotsChange, initialOpen } = props;
	usePublishedValue(shellSlots, onShellSlotsChange);
	usePublishedValue(slots.workbench, onWorkbenchSlotsChange);

	const { bootInputRef, onBootShellRetired } = props;
	const initialFocusPending = useRef(initialOpen);
	const subscribePortal = useCallback(() => {
		if (!initialFocusPending.current || !portalNode) return () => {};
		// The sibling shell may attach the portal in the next commit.
		const observer = new MutationObserver(focusWhenAttached);
		function focusWhenAttached(): void {
			if (!portalNode?.isConnected) return;
			const input = portalNode.querySelector<HTMLInputElement>('[data-agent-surface-autofocus]');
			if (!input) return;
			observer.disconnect();
			initialFocusPending.current = false;
			const boot = bootInputRef?.current;
			const start = boot?.selectionStart;
			const end = boot?.selectionEnd;
			if (boot && boot.value !== input.value) flushSync(() => setInputText(boot.value));
			input.focus({ preventScroll: tier === 'phone' });
			if (typeof start === 'number' && typeof end === 'number') input.setSelectionRange(start, end);
			onBootShellRetired?.();
		}
		observer.observe(portalNode.ownerDocument.body, { childList: true, subtree: true });
		focusWhenAttached();
		return () => observer.disconnect();
	}, [portalNode, tier, bootInputRef, onBootShellRetired]);
	useSyncExternalStore(subscribePortal, noSnapshot, noSnapshot);

	const activeCardKind = currentCardKind ?? exchange.preview?.proposedCard?.cardKind ?? null;
	const hasCard = activeCardKind !== null;
	const surfaceTitle =
		activeCardKind === null ? undefined : `Agent · ${cardTitleFor(activeCardKind)}`;
	const controls = { onRetry: exchange.retry, onCancel: cancelTask };
	const detailsButtonRef = useRef<HTMLButtonElement | null>(null);
	const sectionContext = {
		knownWorkspaces: props.knownWorkspaces ?? [],
		publishedLocation,
		onRevealTarget: revealBoardTarget,
		onClarify: (refinedPrompt: string): void => {
			exchange.send(refinedPrompt);
		},
		onNavigate: navigate,
	};
	const frame = (
		<AgentSurfaceFrame
			skipOpenAnimation={skipOpenAnimation}
			{...(surfaceTitle === undefined ? {} : { title: surfaceTitle })}
			location={location}
			openness={placement.openness}
			floatingOrigin={placement.floatingOrigin}
			foldedLine={formatFoldedTaskLine(task, cardTitleFor)}
			quickActions={
				<>
					<Button
						type="button"
						variant="outline"
						size="xs"
						shape="pill"
						onClick={() => openDestination('/approvals')}
					>
						<CheckCircle2Icon aria-hidden="true" />
						Approvals
					</Button>
					{navigation.showOrganizationAdmin ? (
						<Button
							type="button"
							variant="outline"
							size="xs"
							shape="pill"
							onClick={openWorkspaceDraft}
						>
							<FolderPlusIcon aria-hidden="true" />
							New workspace
						</Button>
					) : null}
					<Button
						type="button"
						variant="outline"
						size="xs"
						shape="pill"
						onClick={() => openDestination('/me')}
					>
						<ShieldIcon aria-hidden="true" />
						Security
					</Button>
				</>
			}
			input={
				<AgentSurfaceAskInput
					onStop={exchange.stop}
					value={inputText}
					hasDraft={hasCard}
					replying={task !== null}
					search={localSearch}
					phase={task?.state.kind ?? 'ready'}
					matches={matches}
					selectedMatchIndex={selectedMatchIndex}
					onValueChange={(value): void => {
						setInputText(value);
						setSelectedMatchIndex(null);
					}}
					onSelectMatchIndex={setSelectedMatchIndex}
					onChooseMatch={chooseMatch}
					onSubmitAsk={(): void => {
						sendAsk(inputText);
					}}
				/>
			}
			exchange={
				task === null ? null : (
					<AgentSurfaceExchange
						task={task}
						streamingTurnId={task.state.kind === 'working' ? task.state.turnId : null}
						streamingText={exchange.preview?.replyText ?? ''}
						sections={exchange.sections}
						{...sectionContext}
						preparingDetails={exchange.preview?.mode === 'detail-drawer'}
						reopenDetails={exchange.detailDrawer ? exchange.reopenDetailDrawer : null}
						detailsButtonRef={detailsButtonRef}
					/>
				)
			}
			notice={
				task === null ? null : (
					<AgentSurfaceTaskActions
						task={task}
						{...controls}
						hasCard={hasCard}
						notice={notice}
						limitReached={exchange.limitReached}
						onNewTask={() => {
							if (task.draft) setConfirmDiscardDraftOpen(true);
							else clearTaskOnly();
						}}
					/>
				)
			}
			card={
				task === null || !hasCard ? null : (
					<AgentSurfaceTaskCard
						key={task.taskId}
						task={task}
						preview={exchange.preview}
						knownPasskeys={props.knownPasskeys ?? []}
						onEditField={editField}
						onActionPress={commit.press}
						onCheckAgain={commit.checkAgain}
						settling={commit.settling}
						onCancel={cancelTask}
						onNavigate={navigate}
						canCreate={navigation.showOrganizationAdmin}
					/>
				)
			}
			announcement={announcement}
			onOpen={(): void => {
				flushSync(() => openSurface(document.activeElement));
			}}
			onFold={foldSurface}
			onMove={(nextLocation): void => {
				updatePlacement({ location: nextLocation });
			}}
			onFloatingOriginChange={(floatingOrigin): void => {
				updatePlacement({ floatingOrigin });
			}}
			returnFocusTarget={returnFocusTarget}
			{...(props.forcedTier === undefined ? {} : { forcedTier: props.forcedTier })}
		/>
	);

	return (
		<>
			{props.children ? (
				<AgentSurfaceWorkbenchBridgeProvider
					registerWorkbenchPage={registerWorkbenchPage}
					slots={slots.workbench}
				>
					{props.children(shellSlots)}
				</AgentSurfaceWorkbenchBridgeProvider>
			) : null}
			{portalNode === null ? null : createPortal(frame, portalNode)}
			{exchange.detailDrawer !== null ? (
				<ChunkErrorBoundary
					onRetry={DeferredAgentDetailDrawer.retry}
					onClose={exchange.closeDetailDrawer}
				>
					<Suspense
						fallback={
							exchange.detailDrawer.open ? (
								<aside
									role="dialog"
									aria-label="Agent details"
									aria-busy="true"
									className="fixed inset-y-0 right-0 z-50 w-full max-w-lg bg-card p-4"
								>
									<h2>Agent details</h2>
									<span role="status">Loading details…</span>
									<button
										type="button"
										onClick={() => {
											exchange.closeDetailDrawer();
											detailsButtonRef.current?.focus();
										}}
									>
										Close
									</button>
								</aside>
							) : (
								<span className="sr-only" role="status">
									Closing details…
								</span>
							)
						}
					>
						<DeferredAgentDetailDrawer
							activeItem={exchange.detailDrawer.open ? exchange.detailDrawer : null}
							activeCardKind={activeCardKind}
							onClose={exchange.closeDetailDrawer}
							callbacks={agentSectionCallbacks({
								...sectionContext,
								onRevealTarget: () => {
									exchange.closeDetailDrawer();
									revealBoardTarget?.();
								},
							})}
							detailsButtonRef={detailsButtonRef}
							portalNode={portalNode}
						/>
					</Suspense>
				</ChunkErrorBoundary>
			) : null}
			{commit.dialog}
			<DestructiveConfirmDialog
				severity="warning"
				open={confirmDiscardDraftOpen}
				onOpenChange={setConfirmDiscardDraftOpen}
				title="Discard draft and start a new task?"
				summary="Starting a new task clears the current task conversation and its unsaved draft."
				target={{ label: surfaceTitle ?? 'Current draft' }}
				consequences={[
					'The current task conversation and unsaved draft edits are cleared.',
					'You will start a fresh task with an empty prompt.',
				]}
				reversibility="You can ask Switchboard to draft the change again in a new task."
				confirmLabel="Discard draft"
				confirmIcon={<Trash2Icon className="size-3.5" aria-hidden="true" />}
				onConfirm={clearTaskOnly}
			/>
		</>
	);
}
