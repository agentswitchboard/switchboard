/** @jsxImportSource react */
import type {
	KnownPasskeySummary,
	KnownWorkspaceSummary,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	createAgentSurfacePlacementStore,
	createAgentTaskStore,
	formatFoldedTaskLine,
	type AgentSurfaceEnumerableStorage,
	type AgentSurfacePlacement,
	type AgentTask,
	type AgentTaskLockPort,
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
	createSerializedTaskWriter,
	describeAgentFilledFields,
	editDraftField,
	emptyIncomingAnswer,
	interruptAnswer,
	markNoLongerAvailable,
	MAX_AGENT_ASK_LENGTH,
	MAX_AGENT_TASK_TURNS,
	resolveWriteOutcome,
	retryInterruptedTurn,
	type IncomingAnswer,
	type HostTaskResolution,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-lifecycle';
import {
	AgentSurfaceAskInput,
	AgentSurfaceExchange,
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
	/** Where placement and task are kept; defaults to `window.localStorage`. */
	readonly storage?: AgentSurfaceEnumerableStorage | null;
	readonly lock?: AgentTaskLockPort;
	readonly knownWorkspaces?: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys?: readonly KnownPasskeySummary[];
	/** Goes to another page; defaults to `location.assign`. */
	readonly onNavigate?: (href: string) => void;
	/** Whether a restored draft's target still exists; a missing one shows "No longer available". */
	readonly isTargetAvailable?: (targetRef: string) => boolean;
	readonly cardTitleFor?: (cardKind: string) => string;
	readonly fieldLabelFor?: (cardKind: string, fieldId: string) => string;
	/** Mints task and turn ids; defaults to `crypto.randomUUID`. */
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
 * task store), and places one `AgentSurfaceFrame` in the shell's pane, dock or floating slot, or a
 * Workbench page's reader or docked override. Not mounted in the live shell until DEL-AS-3 (D32).
 *
 * Keyed by person and organization (as `LiveComposeNudgeHost` is keyed by organization): another
 * person or organization starts a fresh scope, and leaving a scope retires its answer in flight.
 */
export function AgentSurfaceHost(props: AgentSurfaceHostProps): React.ReactElement {
	const scopeKey = `${props.navigation.personId ?? 'anon'}:${props.navigation.activeOrganization.organizationId}`;
	return <AgentSurfaceHostScope key={scopeKey} {...props} />;
}

/** One person's agent surface in one organization, for as long as both stay the same. */
function AgentSurfaceHostScope(props: AgentSurfaceHostProps): React.ReactElement {
	const { navigation, onSendAsk } = props;
	const organizationId = navigation.activeOrganization.organizationId;
	const personId = navigation.personId;
	const createId = props.createId ?? defaultCreateAgentId;
	const navigate = props.onNavigate ?? defaultAgentNavigate;
	const cardTitleFor = props.cardTitleFor;
	const fieldLabelFor = props.fieldLabelFor;

	const [storage] = React.useState((): AgentSurfaceEnumerableStorage | null =>
		props.storage === undefined ? browserAgentSurfaceStorage() : props.storage,
	);
	const lock = props.lock;
	// Without a person id the surface cannot be keyed per person, so it keeps nothing in storage.
	const stores = React.useMemo(() => {
		const keyedStorage = personId === undefined ? null : storage;
		const identity = { storage: keyedStorage, personId: personId ?? 'unknown', organizationId };
		return {
			placement: createAgentSurfacePlacementStore(identity),
			task: createAgentTaskStore({ ...identity, ...(lock === undefined ? {} : { lock }) }),
		};
	}, [storage, personId, organizationId, lock]);
	const writer = React.useMemo(() => createSerializedTaskWriter(stores.task), [stores]);

	const [placement, setPlacement] = React.useState<AgentSurfacePlacement>(() => ({
		...stores.placement.load(),
		openness: 'folded',
	}));
	const [task, setTaskState] = React.useState<AgentTask | null>(null);
	const [inputText, setInputText] = React.useState('');
	const [selectedMatchIndex, setSelectedMatchIndex] = React.useState<number | null>(null);
	const [streaming, setStreaming] = React.useState<StreamingAnswer | null>(null);
	const [notice, setNotice] = React.useState<string | null>(null);
	const [announcement, setAnnouncement] = React.useState<AgentSurfaceAnnouncement | null>(null);
	const [workbenchPages, setWorkbenchPages] = React.useState(0);

	const isTargetAvailableRef = React.useRef(props.isTargetAvailable);
	React.useEffect(() => {
		isTargetAvailableRef.current = props.isTargetAvailable;
	});
	const taskRef = React.useRef<AgentTask | null>(null);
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

	const applyResolution = React.useCallback(
		(resolution: HostTaskResolution): void => {
			if (resolution.kind === 'ended') {
				stopStreaming();
				setTask(null);
				return;
			}
			setTask(resolution.task);
			setNotice(resolution.updatedElsewhere ? 'Updated in another tab' : null);
			if (resolution.updatedElsewhere) announce('Updated in another tab');
		},
		[announce, setTask, stopStreaming],
	);

	// The scope's own task comes back folded (R6); the placement already loaded folded above.
	React.useEffect(() => {
		epochRef.current += 1;
		const epoch = epochRef.current;
		void stores.task.restore().then(async (restored): Promise<void> => {
			if (epochRef.current !== epoch || restored.kind !== 'restored') return;
			const targetRef = restored.task.draft?.targetRef ?? null;
			const isTargetAvailable = isTargetAvailableRef.current;
			const targetGone =
				targetRef !== null &&
				isTargetAvailable !== undefined &&
				!isTargetAvailable(targetRef) &&
				restored.task.state.kind !== 'no-longer-available';
			setTask(restored.task);
			if (!targetGone) return;
			await writer.write(
				() => (taskRef.current === null ? null : markNoLongerAvailable(taskRef.current)),
				(outcome): void => {
					if (epochRef.current === epoch) applyResolution(resolveWriteOutcome(outcome));
				},
			);
		});
		return (): void => {
			// Leaving the scope (another organization, or the page going away) retires its answer:
			// a late answer for it is dropped (R7).
			epochRef.current += 1;
			streamingRef.current?.controller.abort();
			streamingRef.current = null;
		};
	}, [stores, writer, setTask, applyResolution]);

	// Another tab's change shows when this tab is next focused (R6, D19).
	React.useEffect(() => {
		function refreshFromStorage(): void {
			const snapshot = stores.task.read();
			const current = taskRef.current;
			if (snapshot.kind === 'active') {
				if (streamingRef.current !== null && snapshot.task.taskId === current?.taskId) return;
				if (
					current?.taskId !== snapshot.task.taskId ||
					current.revision !== snapshot.task.revision
				) {
					setTask(snapshot.task);
				}
				return;
			}
			if (current !== null) {
				stopStreaming();
				setTask(null);
			}
		}
		window.addEventListener('focus', refreshFromStorage);
		return (): void => window.removeEventListener('focus', refreshFromStorage);
	}, [stores, setTask, stopStreaming]);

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
			const begin: StreamingAnswer = { incoming, controller };
			streamingRef.current?.controller.abort();
			streamingRef.current = begin;
			setStreaming(begin);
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
					const progressed: StreamingAnswer = { incoming, controller };
					streamingRef.current = progressed;
					setStreaming(progressed);
				}
			} catch {
				completed = false;
			}
			if (!isCurrent()) return;
			streamingRef.current = null;
			setStreaming(null);
			let filledLabels: readonly string[] = [];
			const finished = incoming;
			await writer.write(
				() => {
					const current = taskRef.current;
					if (current === null || current.taskId !== askedTask.taskId) return null;
					if (!completed) return interruptAnswer(current, finished);
					const applied = applyCompletedAnswer(current, finished);
					const cardKind = applied.task.draft?.cardKind ?? '';
					filledLabels = applied.filledFieldIds.map(
						(fieldId) => fieldLabelFor?.(cardKind, fieldId) ?? fieldId,
					);
					return applied.task;
				},
				(outcome): void => {
					// A late answer for another organization, or for a cancelled task, is dropped.
					if (epochRef.current !== epoch) return;
					applyResolution(resolveWriteOutcome(outcome));
					if (outcome.kind === 'written' && completed) {
						announce(
							filledLabels.length > 0 ? describeAgentFilledFields(filledLabels) : ANSWER_READY,
						);
					}
				},
			);
		},
		[announce, applyResolution, fieldLabelFor, onSendAsk, writer],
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
		const epoch = epochRef.current;
		setInputText('');
		setSelectedMatchIndex(null);
		const settle = (outcome: TaskWriteOutcome): void => {
			if (epochRef.current === epoch) applyResolution(resolveWriteOutcome(outcome));
		};
		let outcome: TaskWriteOutcome | null;
		if (current === null) {
			outcome = await stores.task.startTask({
				taskId: createId(),
				state: { kind: 'working', turnId },
				turns: [{ turnId, ask, reply: null }],
				draft: null,
				viewHandoff: null,
			});
			settle(outcome);
		} else {
			outcome = await writer.write(
				() => (taskRef.current === null ? null : appendAskTurn(taskRef.current, turnId, ask)),
				settle,
			);
		}
		if (outcome?.kind !== 'written') {
			// Another tab's task won or this one ended: the ask was not sent, so its text comes back.
			if (epochRef.current === epoch) setInputText(ask);
			return;
		}
		if (epochRef.current === epoch) await runAnswer(outcome.task, turnId);
	}, [applyResolution, createId, inputText, runAnswer, stores, writer]);

	const retry = React.useCallback(async (): Promise<void> => {
		const epoch = epochRef.current;
		const outcome = await writer.write(
			() => (taskRef.current === null ? null : retryInterruptedTurn(taskRef.current)),
			(settled): void => {
				if (epochRef.current === epoch) applyResolution(resolveWriteOutcome(settled));
			},
		);
		if (outcome?.kind === 'written' && outcome.task.state.kind === 'working') {
			await runAnswer(outcome.task, outcome.task.state.turnId);
		}
	}, [applyResolution, runAnswer, writer]);

	const cancelTask = React.useCallback(async (): Promise<void> => {
		const current = taskRef.current;
		if (current === null) return;
		stopStreaming();
		setTask(null);
		setNotice(null);
		await stores.task.endTask(current.taskId);
	}, [setTask, stopStreaming, stores]);

	// Each keystroke shows at once and is saved in order; the save carries every edit made so far.
	const pendingEditsRef = React.useRef(0);
	const editField = React.useCallback(
		(fieldId: string, value: string): void => {
			const current = taskRef.current;
			const edited = current === null ? null : editDraftField(current, fieldId, value);
			if (edited === null) return;
			setTask(edited);
			pendingEditsRef.current += 1;
			const epoch = epochRef.current;
			void writer.write(
				() => {
					const latest = taskRef.current;
					if (latest === null) pendingEditsRef.current -= 1;
					return latest;
				},
				(outcome): void => {
					pendingEditsRef.current -= 1;
					if (epochRef.current !== epoch) return;
					const latest = taskRef.current;
					if (
						outcome.kind === 'written' &&
						pendingEditsRef.current > 0 &&
						latest?.taskId === outcome.task.taskId
					) {
						// Later keystrokes are still queued: keep them, take the stored revision.
						setTask({ ...latest, revision: outcome.task.revision });
						return;
					}
					applyResolution(resolveWriteOutcome(outcome));
				},
			);
		},
		[applyResolution, setTask, writer],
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
	const shellSlots: AgentSurfaceShellSlots = {
		...slots.shell,
		agentOpen: !folded,
		commandTriggerRef,
		onOpenCommandBar: (): void => {
			if (folded) openSurface(commandTriggerRef.current ?? firstVisibleAgentTrigger());
			else foldSurface();
		},
	};

	const currentCardKind = task?.draft?.cardKind ?? null;
	const frame = (
		<AgentSurfaceFrame
			location={location}
			openness={placement.openness}
			floatingOrigin={placement.floatingOrigin}
			foldedLine={formatFoldedTaskLine(task, cardTitleFor)}
			input={
				<AgentSurfaceAskInput
					value={inputText}
					matches={matches}
					selectedMatchIndex={selectedMatchIndex}
					onValueChange={(value): void => {
						setInputText(value);
						setSelectedMatchIndex(null);
					}}
					onSelectMatchIndex={setSelectedMatchIndex}
					onChooseMatch={(match): void => {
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
				notice === null ? null : (
					<p data-agent-surface-notice="" className="text-xs text-warning">
						{notice}
					</p>
				)
			}
			card={
				task === null ? null : (
					<AgentSurfaceTaskCard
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
						onCancel={(): void => {
							void cancelTask();
						}}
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
