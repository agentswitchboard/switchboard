/** @jsxImportSource react */
import {
	AgentCardDraftView,
	SwitchboardSectionRenderer,
	switchboardCardDeclarationRegistry,
	type KnownPasskeySummary,
	type SwitchboardReadOnlySection,
} from '@agent-collaboration/switchboard-auth-ui';
import { applyAgentFills, type AgentTask } from '@agent-collaboration/switchboard-genui';
import {
	Button,
	Input,
	Message,
	MessageContent,
	MessageScrollerItem,
} from '@agent-collaboration/switchboard-ui';
import * as React from 'react';

import {
	approvalsDeeplinkPath,
	parseApprovalRequestId,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import type { AgentLocalMatch } from '#sign-in-core/pages/islands/agent-surface/agent-local-matches';

import type { AgentPreview } from './agent-ask-transport';
import { MAX_AGENT_ASK_LENGTH } from './agent-surface-lifecycle';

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
	readonly hasDraft?: boolean;
	readonly matches: readonly AgentLocalMatch[];
	readonly selectedMatchIndex: number | null;
	readonly onValueChange: (value: string) => void;
	readonly onSelectMatchIndex: (index: number | null) => void;
	readonly onChooseMatch: (match: AgentLocalMatch) => void;
	readonly onSubmitAsk: () => void;
}): React.ReactElement {
	const { matches, selectedMatchIndex } = props;
	const hasMatches = matches.length > 0;

	function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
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
		if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
		event.preventDefault();
		const selected = selectedMatchIndex === null ? undefined : matches[selectedMatchIndex];
		if (selected !== undefined) {
			props.onChooseMatch(selected);
			return;
		}
		props.onSubmitAsk();
	}

	return (
		<div className="flex flex-col gap-1.5">
			<Input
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
				placeholder={
					props.hasDraft === true ? 'Reply, or edit the card directly…' : 'Ask, or go to a page…'
				}
				value={props.value}
				onChange={(event: React.ChangeEvent<HTMLInputElement>): void => {
					props.onValueChange(event.target.value);
				}}
				onKeyDown={handleKeyDown}
			/>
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

/**
 * The task's turns: each ask under `You` and its reply under `Agent`, the answer still arriving
 * shown as it streams. The labels carry `data-agent-who`, so the surface puts them inline while
 * stacked and on their own lines in the wide card split (Rule 9).
 */
export function AgentSurfaceExchange(props: {
	readonly task: AgentTask;
	readonly streamingTurnId: string | null;
	readonly streamingText: string;
	readonly navigation: SignedInNavigationState;
	readonly sections: readonly SwitchboardReadOnlySection[];
	readonly onClear: () => void;
}): React.ReactElement {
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
				const replyText = streaming ? props.streamingText : (turn.reply?.text ?? '');
				return (
					<MessageScrollerItem key={turn.turnId} messageId={turn.turnId}>
						<Message data-agent-turn="">
							<MessageContent>
								<p data-agent-you="" className="text-xs text-faint-foreground">
									<span data-agent-who="">You</span>
									{turn.ask}
								</p>
								{replyText.length > 0 ? (
									<p
										data-agent-says=""
										data-agent-reply=""
										className="whitespace-pre-wrap text-muted-foreground"
									>
										<span data-agent-who="" className="text-primary-text">
											Agent
										</span>
										{replyText}
									</p>
								) : null}
								{turn.turnId === props.task.turns.at(-1)?.turnId
									? props.sections.map((section, index) => (
											<SwitchboardSectionRenderer
												key={`${turn.turnId}-${index}`}
												section={section}
												callbacks={{
													onClear: props.onClear,
													onClarify: () => {},
													onDiscardProposal: props.onClear,
													onSubmitProposal: () => {},
													pendingApprovals: (props.navigation.pendingDevices ?? []).map(
														(device, index) => ({
															id: String(index),
															kind: 'machine-login',
															title: device.machineLabel,
														}),
													),
												}}
											/>
										))
									: null}
								{turn.reply?.state === 'incomplete' ? (
									<p className="text-xs text-warning">The answer stopped before it finished.</p>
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
	readonly onStop: () => void;
	readonly onCancel: () => void;
	readonly hasCard: boolean;
	readonly notice: string | null;
	readonly limitReached: boolean;
	readonly onNewTask: () => void;
}): React.ReactElement | null {
	const phase = props.task.state.kind;
	if (
		props.hasCard &&
		!props.notice &&
		!props.limitReached &&
		phase !== 'working' &&
		phase !== 'interrupted'
	)
		return null;
	return (
		<div data-agent-task-actions="" className="flex flex-col gap-2">
			{props.notice ? (
				<p role="alert" data-agent-surface-notice="" className="text-xs text-warning">
					{props.notice}
				</p>
			) : null}
			{props.limitReached ? (
				<p className="text-sm">
					This task has reached 20 asks.{' '}
					{props.hasCard
						? 'Finish or cancel the draft, or start a new task.'
						: 'Cancel or start a new task.'}
				</p>
			) : null}
			<div className="flex items-center gap-2">
				{phase === 'working' ? (
					<Button type="button" variant="secondary" size="sm" onClick={props.onStop}>
						Stop
					</Button>
				) : null}
				{phase === 'interrupted' ? (
					<Button type="button" variant="secondary" size="sm" onClick={props.onRetry}>
						Retry
					</Button>
				) : null}
				{!props.hasCard ? (
					<Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>
						Cancel
					</Button>
				) : null}
				{props.limitReached ? (
					<Button type="button" variant="secondary" size="sm" onClick={props.onNewTask}>
						New task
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
	readonly onCheckAgain: () => void;
	readonly onCancel: () => void;
	readonly onNavigate: (href: string) => void;
	readonly canCreate: boolean;
}): React.ReactElement | null {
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
			{incoming.appliedFieldIds.map((fieldId) => (
				<span
					key={fieldId}
					data-agent-field-incoming=""
					data-field-id={fieldId}
					className="text-xs text-muted-foreground"
				>
					{declaration.fields.find((field) => field.fieldId === fieldId)?.label} incoming
				</span>
			))}
			<AgentCardDraftView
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
					Review on Approvals
				</Button>
			) : null}
		</div>
	);
}
