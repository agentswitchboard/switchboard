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
 * selected, sends the text to the agent.
 */
export function AgentSurfaceAskInput(props: {
	readonly value: string;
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
				placeholder="Ask, or go to a page…"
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

/** The task's turns: each ask and its reply, the answer still arriving shown as it streams. */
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
								<p data-agent-you="" className="font-medium text-foreground">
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

/**
 * The task's card: the draft's fields (an agent-filled field carries the filled-by-agent mark),
 * then the task's actions. Fields are read-only while an answer is arriving.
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
			{task.state.kind === 'no-longer-available' ? (
				<p data-agent-no-longer-available="" className="text-sm text-warning">
					No longer available
				</p>
			) : null}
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
			<div className="flex items-center gap-2">
				{task.state.kind === 'interrupted' ? (
					<Button type="button" variant="secondary" size="sm" onClick={props.onRetry}>
						Retry
					</Button>
				) : null}
				<Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>
					Cancel
				</Button>
			</div>
		</div>
	);
}
