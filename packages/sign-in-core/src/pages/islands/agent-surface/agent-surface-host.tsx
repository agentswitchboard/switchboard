/** @jsxImportSource react */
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
import {
	AgentSurfaceFrame,
	AgentSurfaceSlotAnchor,
	useAgentSurfacePortalNode,
	useWorkbenchTier,
	type AgentSurfaceAnnouncement,
	type AgentSurfaceLocation,
	type WorkbenchTier,
} from '@agent-collaboration/switchboard-ui';
import * as React from 'react';
import { createPortal } from 'react-dom';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import {
	buildAgentAskRequest,
	type AgentAskTransport,
} from '#sign-in-core/pages/islands/agent-surface/agent-ask-transport';
import { matchAgentLocalHits } from '#sign-in-core/pages/islands/agent-surface/agent-local-matches';
import {
	appendAskTurn,
	applyCompletedAnswer,
	browserAgentSurfaceStorage,
	describeAgentFilledFields,
	editDraftField,
	emptyIncomingAnswer,
	interruptAnswer,
	MAX_AGENT_ASK_LENGTH,
	MAX_AGENT_TASK_TURNS,
	resolveWriteOutcome,
	restoreScopeTask,
	retryInterruptedTurn,
	type IncomingAnswer,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-lifecycle';
import {
	AgentSurfaceAskInput,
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
import { AgentSurfaceWorkbenchBridgeProvider } from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';

export interface AgentSurfaceHostProps {
	readonly navigation: SignedInNavigationState;
	/** Sends one ask to the agent (DEL-AS-3 supplies the compose-route transport). */
	readonly onSendAsk: AgentAskTransport;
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
	readonly children: (slots: AgentSurfaceShellSlots) => React.ReactNode;
}

interface StreamingAnswer {
	readonly incoming: IncomingAnswer;
	readonly controller: AbortController;
}

const ANSWER_READY = 'Answer ready';

/**
 * The agent surface's host (M1, M4). It owns where the surface sits per person and organization,
 * ⌘K and Escape, the instant local matches, sending asks and the task they start (through the
 * in-memory task store), and places one `AgentSurfaceFrame` in the shell's pane, dock or floating
 * slot, or a Workbench page's reader or docked override. Not mounted in the live shell until
 * DEL-AS-3 (D32).
 *
 * The task memory outlives each scope; scopes are keyed by person and organization (as
 * `LiveComposeNudgeHost` is keyed by organization), so another organization starts a fresh scope,
 * leaving one retires its answer in flight, and coming back finds its task folded (R7).
 */
export function AgentSurfaceHost(props: AgentSurfaceHostProps): React.ReactElement {
	const [ownTaskMemory] = React.useState(createAgentTaskMemory);
	const taskMemory = props.taskMemory ?? ownTaskMemory;
	const scopeKey = `${props.navigation.personId ?? 'anon'}:${props.navigation.activeOrganization.organizationId}`;
	return <AgentSurfaceHostScope key={scopeKey} {...props} taskMemory={taskMemory} />;
}

/** One person's agent surface in one organization, for as long as both stay the same. */
function AgentSurfaceHostScope(
	props: AgentSurfaceHostProps & { readonly taskMemory: AgentTaskMemory },
): React.ReactElement {
	const { navigation, onSendAsk, taskMemory } = props;
	const organizationId = navigation.activeOrganization.organizationId;
	const personId = navigation.personId;
	const createId = props.createId ?? defaultCreateAgentId;
	const navigate = props.onNavigate ?? defaultAgentNavigate;
	const cardTitleFor = props.cardTitleFor;
	const fieldLabelFor = props.fieldLabelFor;

	// Without a person id the placement cannot be keyed per person, so it is not stored either.
	const [stores] = React.useState(() => {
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
	const [initialTask] = React.useState(() =>
		restoreScopeTask(stores.task, props.isTargetAvailable),
	);

	const [placement, setPlacement] = React.useState<AgentSurfacePlacement>(() => ({
		...stores.placement.load(),
		openness: 'folded',
	}));
	const [task, setTaskState] = React.useState<AgentTask | null>(initialTask);
	const [inputText, setInputText] = React.useState('');
	const [selectedMatchIndex, setSelectedMatchIndex] = React.useState<number | null>(null);
	const [streaming, setStreaming] = React.useState<StreamingAnswer | null>(null);
	const [notice, setNotice] = React.useState<string | null>(null);
	const [announcement, setAnnouncement] = React.useState<AgentSurfaceAnnouncement | null>(null);
	const [workbenchPages, setWorkbenchPages] = React.useState(0);

	const taskRef = React.useRef<AgentTask | null>(initialTask);
	const streamingRef = React.useRef<StreamingAnswer | null>(null);
	const epochRef = React.useRef(0);
	const openerRef = React.useRef<HTMLElement | null>(null);
	const commandTriggerRef = React.useRef<HTMLButtonElement | null>(null);
	const portalNode = useAgentSurfacePortalNode();
	const tier = useWorkbenchTier(props.forcedTier);

	const setTask = React.useCallback((next: AgentTask | null): void => {
		taskRef.current = next;
		setTaskState(next);
	}, []);

	const announce = React.useCallback((text: string): void => {
		setAnnouncement((previous) => ({ id: (previous?.id ?? 0) + 1, text }));
	}, []);

	const stopStreaming = React.useCallback((): void => {
		streamingRef.current?.controller.abort();
		streamingRef.current = null;
		setStreaming(null);
	}, []);

	/** Shows what one write left: the written task, the newer task that won, or no task. */
	const applyWrite = React.useCallback(
		(outcome: TaskWriteOutcome): void => {
			const resolution = resolveWriteOutcome(outcome);
			if (resolution.kind === 'ended') {
				stopStreaming();
				setTask(null);
				return;
			}
			setTask(resolution.task);
			setNotice(resolution.updatedElsewhere ? agentTaskConflictMessage : null);
			if (resolution.updatedElsewhere) announce(agentTaskConflictMessage);
		},
		[announce, setTask, stopStreaming],
	);

	// Leaving the scope (another organization, or the page going away) retires its answer in flight:
	// a late answer for it is dropped (R7).
	React.useEffect(
		() => (): void => {
			epochRef.current += 1;
			streamingRef.current?.controller.abort();
			streamingRef.current = null;
		},
		[],
	);

	const updatePlacement = React.useCallback(
		(change: Partial<AgentSurfacePlacement>): void => {
			setPlacement((current) => {
				const next = { ...current, ...change };
				stores.placement.save(next);
				return next;
			});
		},
		[stores],
	);

	const openSurface = React.useCallback(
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

	const foldSurface = React.useCallback((): void => {
		setSelectedMatchIndex(null);
		updatePlacement({ openness: 'folded' });
	}, [updatePlacement]);

	const returnFocusTarget = React.useCallback((): HTMLElement | null => {
		const opener = openerRef.current;
		if (opener !== null && opener.isConnected && opener.getClientRects().length > 0) return opener;
		const trigger = commandTriggerRef.current;
		if (trigger !== null && trigger.getClientRects().length > 0) return trigger;
		return firstVisibleAgentTrigger();
	}, []);

	// ⌘K / Ctrl+K opens and focuses the surface from anywhere; Escape folds it (R1, R3).
	React.useEffect(() => {
		function handleKeyDown(event: KeyboardEvent): void {
			const isCommandK =
				(event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k';
			if (isCommandK) {
				event.preventDefault();
				event.stopPropagation();
				if (placement.openness === 'folded') {
					openSurface(document.activeElement);
					return;
				}
				const input = portalNode?.querySelector('[data-agent-surface-autofocus]');
				if (input instanceof HTMLElement) input.focus();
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
	}, [placement.openness, portalNode, openSurface, foldSurface]);

	const runAnswer = React.useCallback(
		async (askedTask: AgentTask, turnId: string): Promise<void> => {
			const request = buildAgentAskRequest(askedTask, turnId);
			if (request === null) return;
			const epoch = epochRef.current;
			const controller = new AbortController();
			let incoming = emptyIncomingAnswer(turnId);
			streamingRef.current?.controller.abort();
			streamingRef.current = { incoming, controller };
			setStreaming(streamingRef.current);
			const isCurrent = (): boolean =>
				epochRef.current === epoch && streamingRef.current?.controller === controller;
			let completed = false;
			try {
				for await (const event of onSendAsk(request, controller.signal)) {
					if (!isCurrent()) return;
					if (event.kind === 'done') {
						completed = true;
						break;
					}
					if (event.kind === 'reply-delta') {
						incoming = { ...incoming, replyText: incoming.replyText + event.textDelta };
					} else if (event.kind === 'fill') {
						incoming = {
							...incoming,
							fills: new Map(incoming.fills).set(event.fieldId, event.value),
						};
					} else {
						incoming = {
							...incoming,
							proposedCard: { cardKind: event.cardKind, targetRef: event.targetRef },
						};
					}
					streamingRef.current = { incoming, controller };
					setStreaming(streamingRef.current);
				}
			} catch {
				completed = false;
			}
			// A late answer for another organization, or for a cancelled task, is dropped here; the
			// store's ended marker refuses it even if it got this far (D29).
			if (!isCurrent()) return;
			streamingRef.current = null;
			setStreaming(null);
			const current = taskRef.current;
			if (current === null || current.taskId !== askedTask.taskId) return;
			if (!completed) {
				applyWrite(stores.task.saveTask(interruptAnswer(current, incoming)));
				return;
			}
			const applied = applyCompletedAnswer(current, incoming);
			const outcome = stores.task.saveTask(applied.task);
			applyWrite(outcome);
			if (outcome.kind !== 'written') return;
			const cardKind = applied.task.draft?.cardKind ?? '';
			const filledLabels = applied.filledFieldIds.map(
				(fieldId) => fieldLabelFor?.(cardKind, fieldId) ?? fieldId,
			);
			announce(filledLabels.length > 0 ? describeAgentFilledFields(filledLabels) : ANSWER_READY);
		},
		[announce, applyWrite, fieldLabelFor, onSendAsk, stores],
	);

	const sendAsk = React.useCallback(async (): Promise<void> => {
		const ask = inputText.trim();
		if (ask.length === 0 || ask.length > MAX_AGENT_ASK_LENGTH) return;
		const current = taskRef.current;
		if (current !== null) {
			const busy = ['working', 'committing', 'unconfirmed'].includes(current.state.kind);
			if (busy || current.turns.length >= MAX_AGENT_TASK_TURNS) return;
		}
		const turnId = createId();
		setSelectedMatchIndex(null);
		const outcome =
			current === null
				? stores.task.startTask({
						taskId: createId(),
						state: { kind: 'working', turnId },
						turns: [{ turnId, ask, reply: null }],
						draft: null,
						viewHandoff: null,
					})
				: stores.task.saveTask(appendAskTurn(current, turnId, ask));
		applyWrite(outcome);
		// Not written: the ask was not sent, so its text stays in the input.
		if (outcome.kind !== 'written') return;
		setInputText('');
		await runAnswer(outcome.task, turnId);
	}, [applyWrite, createId, inputText, runAnswer, stores]);

	const retry = React.useCallback(async (): Promise<void> => {
		const current = taskRef.current;
		const retried = current === null ? null : retryInterruptedTurn(current);
		if (retried === null) return;
		const outcome = stores.task.saveTask(retried);
		applyWrite(outcome);
		if (outcome.kind === 'written' && outcome.task.state.kind === 'working') {
			await runAnswer(outcome.task, outcome.task.state.turnId);
		}
	}, [applyWrite, runAnswer, stores]);

	const cancelTask = React.useCallback((): void => {
		const current = taskRef.current;
		if (current === null) return;
		stopStreaming();
		stores.task.endTask(current.taskId);
		setTask(null);
		setNotice(null);
	}, [setTask, stopStreaming, stores]);

	const editField = React.useCallback(
		(fieldId: string, value: string): void => {
			const current = taskRef.current;
			const edited = current === null ? null : editDraftField(current, fieldId, value);
			if (edited !== null) applyWrite(stores.task.saveTask(edited));
		},
		[applyWrite, stores],
	);

	const registerWorkbenchPage = React.useCallback((): (() => void) => {
		setWorkbenchPages((count) => count + 1);
		return (): void => setWorkbenchPages((count) => count - 1);
	}, []);

	const matches = React.useMemo(
		() =>
			matchAgentLocalHits(inputText, {
				navigation,
				knownWorkspaces: props.knownWorkspaces ?? [],
				knownPasskeys: props.knownPasskeys ?? [],
			}),
		[inputText, navigation, props.knownWorkspaces, props.knownPasskeys],
	);

	const location: AgentSurfaceLocation = placement.location;
	const folded = placement.openness === 'folded';
	const slots = resolveAgentSurfaceSlots({
		anchor: <AgentSurfaceSlotAnchor node={portalNode} />,
		location,
		folded,
		tier,
		workbenchPageShowing: workbenchPages > 0,
	});
	const currentCardKind = task?.draft?.cardKind ?? null;
	// A waiting draft shows in the top bar as `Draft · <card title>` while the surface is folded
	// (Rule 2, D34); the shell hides the chip while the surface is open.
	const draftLabel =
		currentCardKind === null ? null : (cardTitleFor?.(currentCardKind) ?? currentCardKind);
	const shellSlots: AgentSurfaceShellSlots = {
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
	};

	// The card slot opens only once the agent proposes a draft, so its unfold plays when the card
	// appears; until then (an answer still arriving, or a reply with no card) the task's actions sit
	// under the exchange.
	const draft = task?.draft ?? null;
	const noticeBanner =
		notice === null ? null : (
			<p data-agent-surface-notice="" className="text-xs text-warning">
				{notice}
			</p>
		);
	const taskActionsWithoutCard =
		task === null || draft !== null ? null : (
			<AgentSurfaceTaskActions
				task={task}
				onRetry={(): void => {
					void retry();
				}}
				onCancel={cancelTask}
			/>
		);

	const frame = (
		<AgentSurfaceFrame
			location={location}
			openness={placement.openness}
			floatingOrigin={placement.floatingOrigin}
			foldedLine={formatFoldedTaskLine(task, cardTitleFor)}
			input={
				<AgentSurfaceAskInput
					value={inputText}
					hasDraft={draft !== null}
					matches={matches}
					selectedMatchIndex={selectedMatchIndex}
					onValueChange={(value): void => {
						setInputText(value);
						setSelectedMatchIndex(null);
					}}
					onSelectMatchIndex={setSelectedMatchIndex}
					onChooseMatch={(match): void => {
						if (location === 'pane' && !folded) foldSurface();
						navigate(match.href);
					}}
					onSubmitAsk={(): void => {
						void sendAsk();
					}}
				/>
			}
			exchange={
				task === null ? null : (
					<AgentSurfaceExchange
						task={task}
						streamingTurnId={streaming?.incoming.turnId ?? null}
						streamingText={streaming?.incoming.replyText ?? ''}
					/>
				)
			}
			notice={
				noticeBanner === null && taskActionsWithoutCard === null ? null : (
					<div className="flex flex-col gap-2">
						{noticeBanner}
						{taskActionsWithoutCard}
					</div>
				)
			}
			card={
				task === null || draft === null ? null : (
					<AgentSurfaceTaskCard
						key={`${task.taskId}:${draft.cardKind}`}
						task={task}
						cardTitle={
							currentCardKind === null ? null : (cardTitleFor?.(currentCardKind) ?? currentCardKind)
						}
						fieldLabelFor={(fieldId): string =>
							fieldLabelFor?.(currentCardKind ?? '', fieldId) ?? fieldId
						}
						onEditField={editField}
						onRetry={(): void => {
							void retry();
						}}
						onCancel={cancelTask}
					/>
				)
			}
			announcement={announcement}
			onOpen={(): void => {
				openSurface(document.activeElement);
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
			<AgentSurfaceWorkbenchBridgeProvider
				registerWorkbenchPage={registerWorkbenchPage}
				slots={slots.workbench}
			>
				{props.children(shellSlots)}
			</AgentSurfaceWorkbenchBridgeProvider>
			{portalNode === null ? null : createPortal(frame, portalNode)}
		</>
	);
}
