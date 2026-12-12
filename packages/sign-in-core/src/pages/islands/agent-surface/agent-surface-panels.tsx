/** @jsxImportSource react */
import type { AgentTask } from '@agent-collaboration/switchboard-genui';
import {
	Button,
	Input,
	Message,
	MessageContent,
	MessageScrollerItem,
} from '@agent-collaboration/switchboard-ui';
import { SparklesIcon } from 'lucide-react';
import * as React from 'react';

import type { AgentLocalMatch } from '#sign-in-core/pages/islands/agent-surface/agent-local-matches';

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
}): React.ReactElement {
	return (
		<>
			{props.task.turns.map((turn) => {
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

/** Says a task's target is gone; nothing while it is still there. */
function NoLongerAvailableNotice(props: { readonly task: AgentTask }): React.ReactElement | null {
	return props.task.state.kind === 'no-longer-available' ? (
		<p data-agent-no-longer-available="" className="text-sm text-warning">
			No longer available
		</p>
	) : null;
}

/** Retry (only after an answer was cut off) and Cancel. */
function AgentSurfaceTaskButtons(props: {
	readonly task: AgentTask;
	readonly onRetry: () => void;
	readonly onCancel: () => void;
}): React.ReactElement {
	return (
		<div className="flex items-center gap-2">
			{props.task.state.kind === 'interrupted' ? (
				<Button type="button" variant="secondary" size="sm" onClick={props.onRetry}>
					Retry
				</Button>
			) : null}
			<Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>
				Cancel
			</Button>
		</div>
	);
}

/**
 * A task's actions while it has no draft card (an answer still arriving, or a reply with no card):
 * shown under the exchange, so Cancel and Retry stay in reach without taking the card's place.
 */
export function AgentSurfaceTaskActions(props: {
	readonly task: AgentTask;
	readonly onRetry: () => void;
	readonly onCancel: () => void;
}): React.ReactElement {
	return (
		<div data-agent-task-actions="" className="flex flex-col gap-2">
			<NoLongerAvailableNotice task={props.task} />
			<AgentSurfaceTaskButtons
				task={props.task}
				onRetry={props.onRetry}
				onCancel={props.onCancel}
			/>
		</div>
	);
}

/**
 * The task's card, once it has a draft: the draft's fields (an agent-filled field carries the
 * filled-by-agent mark), then the task's actions. Fields are read-only while an answer is arriving.
 */
export function AgentSurfaceTaskCard(props: {
	readonly task: AgentTask;
	readonly cardTitle: string | null;
	readonly fieldLabelFor: (fieldId: string) => string;
	readonly onEditField: (fieldId: string, value: string) => void;
	readonly onRetry: () => void;
	readonly onCancel: () => void;
}): React.ReactElement {
	const { task } = props;
	const working = task.state.kind === 'working';
	const fields = task.draft === null ? [] : Object.entries(task.draft.fields);
	return (
		<div data-agent-task-card="" className="flex flex-col gap-2.5">
			{props.cardTitle !== null ? (
				<p className="text-sm font-semibold text-foreground">{props.cardTitle}</p>
			) : null}
			<NoLongerAvailableNotice task={task} />
			{fields.map(([fieldId, field]) => {
				const label = props.fieldLabelFor(fieldId);
				return (
					<label key={fieldId} className="flex flex-col gap-1 text-xs text-muted-foreground">
						<span className="flex items-center gap-1.5">
							{label}
							{field.filledBy === 'agent' ? (
								<SparklesIcon
									role="img"
									aria-label="Filled by agent"
									className="size-3.5 text-composer"
								/>
							) : null}
						</span>
						<Input
							aria-label={label}
							value={field.value}
							readOnly={working}
							onChange={(event: React.ChangeEvent<HTMLInputElement>): void => {
								props.onEditField(fieldId, event.target.value);
							}}
						/>
					</label>
				);
			})}
			<AgentSurfaceTaskButtons task={task} onRetry={props.onRetry} onCancel={props.onCancel} />
		</div>
	);
}
