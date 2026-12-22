/** @jsxImportSource react */
import {
	AgentCardDraftView,
	SwitchboardSectionRenderer,
	switchboardCardDeclarationRegistry,
	type KnownPasskeySummary,
	type KnownWorkspaceSummary,
	type SwitchboardComposerCallbacks,
	type SwitchboardSection,
} from '@agent-collaboration/switchboard-auth-ui';
import { applyAgentFills, type AgentTask } from '@agent-collaboration/switchboard-genui';
import {
	Button,
	Input,
	IconTooltip,
	Message,
	MessageContent,
	MessageScrollerItem,
} from '@agent-collaboration/switchboard-ui';
import {
	ArrowUpIcon,
	ArrowRightIcon,
	SquareIcon,
	RefreshCwIcon,
	XIcon,
	PlusIcon,
} from 'lucide-react';
import {
	useCallback,
	useRef,
	type RefObject,
	type ReactElement,
	type KeyboardEvent,
	type ChangeEvent,
} from 'react';

import {
	approvalsDeeplinkPath,
	parseApprovalRequestId,
} from '#sign-in-core/contracts/sign-in-navigation';
import type { AgentLocalMatch } from '#sign-in-core/pages/islands/agent-surface/agent-local-matches';

import type { AgentPreview } from './agent-ask-transport';
import { MAX_AGENT_ASK_LENGTH } from './agent-surface-lifecycle';
import { AgentWorkingGlyph } from './agent-working-glyph';
import type { PublishedAgentLocation } from './use-agent-location';

const readyInput = {
	placeholder: 'Ask, or tell me what to fill…',
	submitAriaLabel: 'Send message',
	inputDisabled: false,
} as const;
export const AGENT_TASK_PHASE_PRESENTATION = {
	ready: readyInput,
	interrupted: readyInput,
	working: { placeholder: 'Waiting for the agent…', submitAriaLabel: 'Stop', inputDisabled: true },
	committing: { ...readyInput, placeholder: 'Saving…', inputDisabled: true },
	unconfirmed: { ...readyInput, placeholder: 'Check the result below', inputDisabled: true },
	'no-longer-available': {
		...readyInput,
		placeholder: 'Cancel the draft below',
		inputDisabled: true,
	},
} satisfies Readonly<
	Record<
		AgentTask['state']['kind'],
		{ placeholder: string; submitAriaLabel: string; inputDisabled: boolean }
	>
>;

const MATCH_LIST_ID = 'agent-surface-instant-matches';

function matchOptionId(index: number): string {
	return `${MATCH_LIST_ID}-${String(index)}`;
}

/**
 * The surface input and its instant matches (R2): a combobox whose listbox shows destinations as
 * the person types. Arrow keys select a match; Enter goes to the selected match, or, with nothing
 * selected, sends the text to the agent. With a draft open, it invites a reply or a direct edit of
 * the card instead (Rule 9).
 */
export function AgentSurfaceAskInput(props: {
	readonly value: string;
	/** A draft card is open; the placeholder then invites a reply or a direct edit. */
	readonly hasDraft: boolean;
	readonly phase: AgentTask['state']['kind'];
	readonly matches: readonly AgentLocalMatch[];
	readonly selectedMatchIndex: number | null;
	readonly onValueChange: (value: string) => void;
	readonly onSelectMatchIndex: (index: number | null) => void;
	readonly onChooseMatch: (match: AgentLocalMatch) => void;
	readonly onSubmitAsk: () => void;
	readonly onStop: () => void;
}): ReactElement {
	const { phase, selectedMatchIndex } = props;
	const presentation = AGENT_TASK_PHASE_PRESENTATION[phase];
	const working = phase === 'working';
	const matches = presentation.inputDisabled ? [] : props.matches;
	const selected = selectedMatchIndex === null ? undefined : matches[selectedMatchIndex];
	const label = selected === undefined ? presentation.submitAriaLabel : `Open ${selected.label}`;
	const composing = useRef(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const restoreFocus = useRef(false);
	const empty = props.value.trim().length === 0;
	const disabled = !working && (presentation.inputDisabled || empty);
	// React detaches the previous ref before the disabled button loses native focus.
	const actionRef = useCallback(
		(node: HTMLButtonElement | null) => {
			if (!node) return undefined;
			if (disabled && restoreFocus.current) inputRef.current?.focus();
			restoreFocus.current = false;
			return (): void => {
				restoreFocus.current = node === document.activeElement;
			};
		},
		[disabled],
	);
	const placeholder =
		!presentation.inputDisabled && props.hasDraft
			? 'Reply, or edit the card directly…'
			: presentation.placeholder;
	const hasMatches = matches.length > 0;

	function submit(): void {
		if (presentation.inputDisabled || empty || composing.current) return;
		if (selected !== undefined) props.onChooseMatch(selected);
		else props.onSubmitAsk();
	}
	function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
		if (presentation.inputDisabled || event.nativeEvent.isComposing || composing.current) return;
		if (event.key === 'ArrowDown' && hasMatches) {
			event.preventDefault();
			props.onSelectMatchIndex(
				selectedMatchIndex === null ? 0 : Math.min(matches.length - 1, selectedMatchIndex + 1),
			);
			return;
		}
		if (event.key === 'ArrowUp' && hasMatches) {
			event.preventDefault();
			props.onSelectMatchIndex(
				selectedMatchIndex === null || selectedMatchIndex === 0 ? null : selectedMatchIndex - 1,
			);
			return;
		}
		if (event.key !== 'Enter') return;
		event.preventDefault();
		submit();
	}

	return (
		<div className="flex flex-col gap-1.5">
			<div
				data-agent-ask-row=""
				className="flex min-w-0 items-center gap-2 rounded-lg border border-border-strong bg-input p-1 pl-3 focus-within:border-wb-border-selected"
			>
				<Input
					ref={inputRef}
					disabled={phase === 'unconfirmed' || phase === 'committing'}
					readOnly={phase === 'working' || phase === 'no-longer-available'}
					onCompositionStart={() => {
						composing.current = true;
					}}
					onCompositionEnd={() => {
						composing.current = false;
					}}
					maxLength={MAX_AGENT_ASK_LENGTH}
					role="combobox"
					aria-label="Ask Switchboard"
					aria-autocomplete="list"
					aria-expanded={hasMatches}
					aria-controls={MATCH_LIST_ID}
					{...(selectedMatchIndex === null
						? {}
						: { 'aria-activedescendant': matchOptionId(selectedMatchIndex) })}
					data-agent-surface-autofocus=""
					enterKeyHint="send"
					placeholder={placeholder}
					value={props.value}
					onChange={(event: ChangeEvent<HTMLInputElement>): void => {
						props.onValueChange(event.target.value);
					}}
					onKeyDown={handleKeyDown}
				/>
				<IconTooltip label={label}>
					<Button
						type="button"
						shape="pill"
						size="icon-xs"
						aria-label={label}
						ref={actionRef}
						phoneHitbox
						variant={working ? 'secondary' : 'default'}
						disabled={disabled}
						onMouseDown={(event) => event.preventDefault()}
						onClick={
							working
								? (): void => {
										inputRef.current?.focus();
										props.onStop();
									}
								: submit
						}
					>
						{working ? (
							<SquareIcon className="size-3 fill-current" aria-hidden="true" />
						) : (
							<ArrowUpIcon aria-hidden="true" />
						)}
					</Button>
				</IconTooltip>
			</div>
			{props.value.length > 0 ? (
				<span className="self-end text-xs text-muted-foreground">
					{props.value.length} / {MAX_AGENT_ASK_LENGTH}
				</span>
			) : null}
			<ul
				id={MATCH_LIST_ID}
				role="listbox"
				aria-label="Instant matches"
				className="flex flex-col gap-0.5 empty:hidden"
			>
				{matches.map((match, index) => (
					<li
						key={match.matchId}
						id={matchOptionId(index)}
						role="option"
						aria-selected={index === selectedMatchIndex}
						data-agent-instant-match=""
						className={
							index === selectedMatchIndex
								? 'cursor-pointer rounded-md bg-accent px-2.5 py-1.5 text-sm text-foreground'
								: 'cursor-pointer rounded-md px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-accent'
						}
						onMouseDown={(event): void => {
							// Keep focus in the input while choosing with a pointer.
							event.preventDefault();
						}}
						onClick={(): void => {
							props.onChooseMatch(match);
						}}
					>
						{match.label}
					</li>
				))}
			</ul>
		</div>
	);
}

interface AgentSectionContext {
	readonly onClarify: (refinedPrompt: string) => void;
	readonly onNavigate: (href: string) => void;
	readonly knownWorkspaces: readonly KnownWorkspaceSummary[];
	readonly publishedLocation: PublishedAgentLocation | null;
	readonly onRevealTarget: (() => void) | undefined;
}

export function agentSectionCallbacks(props: AgentSectionContext): SwitchboardComposerCallbacks {
	const {
		boardThreads,
		pendingApprovals,
		pendingApprovalsState,
		onOpenApproval,
		unreadThreadIds,
		liveAgents,
		onSelectBoardThread,
		onReplyOnBoard,
		onNudgeAgent,
	} = props.publishedLocation ?? {};
	return {
		onClarify: props.onClarify,
		onNavigate: props.onNavigate,
		knownWorkspaces: props.knownWorkspaces,
		pendingApprovals: pendingApprovals ?? [],
		pendingApprovalsState: pendingApprovalsState ?? 'unmounted',
		...(onOpenApproval
			? {
					onOpenApproval: (id): void => {
						onOpenApproval(id);
						props.onRevealTarget?.();
					},
				}
			: {}),
		...(boardThreads ? { boardThreads } : {}),
		...(unreadThreadIds ? { unreadThreadIds } : {}),
		...(liveAgents ? { liveAgents } : {}),
		...(onSelectBoardThread
			? {
					onSelectBoardThread: (threadId): void => {
						onSelectBoardThread(threadId);
						props.onRevealTarget?.();
					},
				}
			: {}),
		...(onReplyOnBoard
			? {
					onReplyOnBoard: (target): void => {
						onReplyOnBoard(target);
						props.onRevealTarget?.();
					},
				}
			: {}),
		...(onNudgeAgent
			? {
					onNudgeAgent: (target): void => {
						onNudgeAgent(target);
						props.onRevealTarget?.();
					},
				}
			: {}),
	};
}

/** Sections arrive in order and can repeat a kind within a turn. */
export function AgentAnswerSections(props: {
	readonly sections: readonly SwitchboardSection[];
	readonly callbacks: SwitchboardComposerCallbacks;
}): ReactElement {
	const counts = new Map<SwitchboardSection['kind'], number>();
	return (
		<>
			{props.sections.map((section) => {
				const ordinal = (counts.get(section.kind) ?? 0) + 1;
				counts.set(section.kind, ordinal);
				return (
					<SwitchboardSectionRenderer
						key={`${section.kind}-${ordinal}`}
						section={section}
						callbacks={props.callbacks}
					/>
				);
			})}
		</>
	);
}

/**
 * The task's turns: each ask under `You` and its reply under `Agent`, the answer still arriving
 * shown as it streams. The labels carry `data-agent-who`, so the surface puts them inline while
 * stacked and on their own lines in the wide card split (Rule 9).
 */
export function AgentSurfaceExchange(
	props: AgentSectionContext & {
		readonly task: AgentTask;
		readonly streamingTurnId: string | null;
		readonly streamingText: string;
		readonly sections: readonly SwitchboardSection[];
		readonly preparingDetails: boolean;
		readonly reopenDetails: (() => void) | null;
		readonly detailsButtonRef: RefObject<HTMLButtonElement | null>;
	},
): ReactElement {
	const callbacks = agentSectionCallbacks(props);
	return (
		<>
			{props.task.turns.map((turn) => {
				if (
					props.task.state.kind === 'interrupted' &&
					props.task.state.reason === 'rate-limited' &&
					turn.turnId === props.task.state.turnId
				)
					return null;
				const streaming = turn.turnId === props.streamingTurnId;
				const isLatestTurn = turn.turnId === props.task.turns.at(-1)?.turnId;
				const replyText = streaming ? props.streamingText : (turn.reply?.text ?? '');
				return (
					<MessageScrollerItem key={turn.turnId} messageId={turn.turnId}>
						<Message data-agent-turn="">
							<MessageContent>
								<p data-agent-you="" className="text-xs wrap-anywhere text-muted-foreground">
									<span data-agent-who="" className="text-xs text-faint-foreground">
										You
									</span>
									{turn.ask}
								</p>
								{replyText.length > 0 ? (
									<p
										data-agent-says=""
										data-agent-reply=""
										className="text-sm whitespace-pre-wrap wrap-anywhere text-foreground"
									>
										<span data-agent-who="" className="text-xs text-primary-text">
											Agent
										</span>
										{replyText}
									</p>
								) : null}
								{streaming &&
								replyText.length === 0 &&
								!props.preparingDetails &&
								!(isLatestTurn && props.sections.length > 0) ? (
									<p
										data-agent-thinking=""
										className="flex items-center gap-2 text-xs text-muted-foreground"
									>
										<span data-agent-who="" className="text-xs text-primary-text">
											Agent
										</span>
										<AgentWorkingGlyph />
										<span>Thinking…</span>
									</p>
								) : null}
								{isLatestTurn ? (
									<AgentAnswerSections sections={props.sections} callbacks={callbacks} />
								) : null}
								{streaming && props.preparingDetails ? (
									<p role="status" className="text-xs text-muted-foreground">
										Preparing inspection details…
									</p>
								) : null}
								{props.reopenDetails && turn.turnId === props.task.turns.at(-1)?.turnId ? (
									<Button
										ref={props.detailsButtonRef}
										type="button"
										variant="outline"
										size="xs"
										phoneHitbox
										onClick={props.reopenDetails}
									>
										Open details
									</Button>
								) : null}
								{turn.reply?.state === 'incomplete' ? (
									<p className="text-xs text-warning">Incomplete reply</p>
								) : null}
							</MessageContent>
						</Message>
					</MessageScrollerItem>
				);
			})}
		</>
	);
}

export function AgentSurfaceTaskActions(props: {
	readonly task: AgentTask;
	readonly onRetry: () => void;

	readonly onCancel: () => void;
	readonly hasCard: boolean;
	readonly notice: string | null;
	readonly limitReached: boolean;
	readonly onNewTask: () => void;
}): ReactElement | null {
	const phase = props.task.state.kind;
	if (props.hasCard && !props.notice && !props.limitReached && phase !== 'interrupted') return null;
	return (
		<div data-agent-task-actions="" className="flex flex-col gap-2">
			{props.notice ? (
				<p role="alert" data-agent-surface-notice="" className="text-xs text-warning">
					{props.notice}
				</p>
			) : null}
			{props.limitReached ? (
				<p className="text-sm">
					You’ve sent 20 messages in this task.{' '}
					{props.hasCard
						? 'Finish or cancel the draft, or start a new task.'
						: 'Start a new task to continue.'}
				</p>
			) : null}
			<div className="flex items-center gap-2">
				{phase === 'interrupted' ? (
					<Button type="button" variant="secondary" size="sm" onClick={props.onRetry}>
						<RefreshCwIcon className="size-3.5" aria-hidden="true" />
						<span>Retry</span>
					</Button>
				) : null}
				{!props.hasCard ? (
					<Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>
						<XIcon className="size-3.5" aria-hidden="true" />
						<span>Cancel</span>
					</Button>
				) : null}
				{props.limitReached ? (
					<Button type="button" variant="secondary" size="sm" onClick={props.onNewTask}>
						<PlusIcon className="size-3.5" aria-hidden="true" />
						<span>New task</span>
					</Button>
				) : null}
			</div>
		</div>
	);
}

export function AgentSurfaceTaskCard(props: {
	readonly task: AgentTask;
	readonly preview: AgentPreview | null;
	readonly knownPasskeys: readonly KnownPasskeySummary[];
	readonly onEditField: (fieldId: string, value: string) => void;
	readonly onActionPress: (actionId: string) => void;
	readonly settling: boolean;
	readonly onCheckAgain: () => void;
	readonly onCancel: () => void;
	readonly onNavigate: (href: string) => void;
	readonly canCreate: boolean;
}): ReactElement | null {
	const { task, preview } = props;
	const { draft } = task;
	const card = draft ?? preview?.proposedCard;
	const declaration = card ? switchboardCardDeclarationRegistry.get(card.cardKind) : null;
	if (!card || !declaration) return null;
	const incoming = applyAgentFills(
		declaration,
		{ cardKind: card.cardKind, fields: draft?.fields ?? {} },
		preview?.fills ?? [],
	);
	const fields = incoming.nextFields;
	const working = task.state.kind === 'working';
	const approval = card.cardKind === 'approvalDecision';
	const approvalId = approval
		? parseApprovalRequestId(fields['requestId']?.value ?? card.targetRef ?? '')
		: null;
	const disabled = approval || (card.cardKind === 'createWorkspace' && !props.canCreate);
	return (
		<div data-agent-task-card="" className="flex flex-col gap-2.5">
			<AgentCardDraftView
				settling={props.settling}
				incomingFieldIds={incoming.appliedFieldIds}
				declaration={declaration}
				fields={fields}
				phase={draft?.phase ?? 'ready'}
				readOnly={working || disabled}
				preparedActionId={draft?.preparedActionId ?? null}
				committingActionId={draft?.commitAttempt?.actionId ?? null}
				lastCommitError={draft?.lastCommitError ?? null}
				destructiveTargetId={fields['passkeyId']?.value ?? null}
				trustedDestructiveTargets={props.knownPasskeys.map(({ id, label }) => ({
					id,
					displayName: label,
				}))}
				onFieldChange={props.onEditField}
				onActionPress={props.onActionPress}
				onCheckAgain={props.onCheckAgain}
				onCancel={props.onCancel}
			/>
			{approvalId && task.state.kind === 'ready' ? (
				<Button type="button" onClick={() => props.onNavigate(approvalsDeeplinkPath(approvalId))}>
					<ArrowRightIcon className="size-3.5" aria-hidden="true" />
					<span>Review in Approvals</span>
				</Button>
			) : null}
		</div>
	);
}
