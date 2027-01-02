import { isQuestionNumberSpelling } from './question-number';
export { isQuestionNumberSpelling };
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { ConfirmActionButton } from '@agent-collaboration/switchboard-ui/ui/confirm-action-button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import { CheckIcon, HelpCircleIcon, LayersIcon, SendIcon, SquareIcon, XIcon } from 'lucide-react';
import { useId, useState, type ReactElement } from 'react';

import {
	ApprovalCardDetails,
	ApprovalCardSurface,
	decidedWorkspaceLabelClass,
	type ApprovalDetailsInteraction,
} from './approval-card-details';
import { ApprovalOriginBadges } from './approval-request-badges';
import {
	isTerminalApprovalStatus,
	multiChoiceAnswerSeparator,
	multiChoiceSelectionBounds,
	readMultiChoiceAnswer,
	type ApprovalRequestRecord,
	type QuestionField,
} from './approval-schema';
import { requestPresentation } from './approval-status-presentation';
import { LiteralText } from './literal-text';
import { encodeQuestionAnswer, questionAnswerExcessBytes } from './question-answer';
import { useApprovalConfirmation } from './use-approval-confirmation';
import { visibleLiteralText } from './visible-literal-text';

type ProviderQuestionRecord = Extract<ApprovalRequestRecord, { readonly kind: 'providerQuestion' }>;
type MultiChoiceField = Extract<QuestionField, { readonly kind: 'multiChoice' }>;
type QuestionAction = 'submit' | 'decline' | 'abort';

/**
 * Answers keyed by `fieldId`. Boolean fields answer `'true'` or `'false'`; single choices their
 * `optionId`; multiple choices their selected `optionId`s joined by `,`; numbers their decimal
 * spelling.
 */
export type ProviderQuestionAnswers = Readonly<Record<number, string>>;

export interface ProviderQuestionCardProps extends ApprovalDetailsInteraction {
	readonly request: ProviderQuestionRecord;
	readonly onSubmit: (requestId: string, values: ProviderQuestionAnswers) => void;
	readonly onDecline: (requestId: string) => void;
	readonly onAbort?: (requestId: string) => void;
	/** True while a decision for this request is in flight: every action is disabled. */
	readonly busy?: boolean;
	readonly onSelectWorkspace?: (workspaceId: string) => void;
}

interface QuestionChoiceButton {
	readonly value: string;
	readonly label: string;
	readonly optionNumber?: number;
}

const BOOLEAN_CHOICES: readonly QuestionChoiceButton[] = [
	{ value: 'true', label: 'Yes' },
	{ value: 'false', label: 'No' },
];

function assertNever(value: never): never {
	throw new Error(`Unhandled provider question variant: ${JSON.stringify(value)}`);
}

/** Whether a field's current answer is absent, usable, or present but not sendable. */
export type QuestionFieldAnswerState = 'empty' | 'valid' | 'invalid';

export function readQuestionFieldAnswerState(
	field: QuestionField,
	answer: string | undefined,
): QuestionFieldAnswerState {
	switch (field.kind) {
		case 'text':
			return (answer ?? '').trim().length > 0 ? 'valid' : 'empty';
		case 'number': {
			const spelling = (answer ?? '').trim();
			if (spelling.length === 0) return 'empty';
			return isQuestionNumberSpelling(spelling) ? 'valid' : 'invalid';
		}
		case 'boolean':
		case 'singleChoice':
			return answer === undefined ? 'empty' : 'valid';
		case 'multiChoice': {
			const selected = readMultiChoiceAnswer(answer);
			if (selected.length === 0) return 'empty';
			const bounds = multiChoiceSelectionBounds(field);
			return selected.length >= bounds.min && selected.length <= bounds.max ? 'valid' : 'invalid';
		}
		default:
			return assertNever(field);
	}
}

function listChoiceButtons(
	field: Extract<QuestionField, { readonly kind: 'boolean' | 'singleChoice' }>,
): readonly QuestionChoiceButton[] {
	switch (field.kind) {
		case 'boolean':
			return BOOLEAN_CHOICES;
		case 'singleChoice':
			return field.options.map((option) => ({
				value: String(option.optionId),
				label: option.label,
				optionNumber: option.optionId,
			}));
		default:
			return assertNever(field);
	}
}

function toggleMultiChoiceAnswer(answer: string | undefined, optionId: number): string {
	const selected = readMultiChoiceAnswer(answer);
	const next = selected.includes(optionId)
		? selected.filter((selectedId) => selectedId !== optionId)
		: [...selected, optionId];
	return next.map(String).join(multiChoiceAnswerSeparator);
}

function formatMultiChoiceHint(field: MultiChoiceField): string {
	const bounds = multiChoiceSelectionBounds(field);
	if (bounds.min === bounds.max) return `Choose ${String(bounds.min)}`;
	if (bounds.min === 0) return `Choose up to ${String(bounds.max)}`;
	return `Choose ${String(bounds.min)} to ${String(bounds.max)}`;
}

function QuestionFieldHeading(props: {
	readonly label: string;
	readonly description: string | undefined;
	readonly labelFor?: string;
	readonly labelId?: string;
	readonly hint?: string;
}): ReactElement {
	return (
		<div className="flex flex-col gap-0.5">
			<div className="flex items-baseline justify-between gap-2">
				{props.labelFor !== undefined ? (
					<label
						htmlFor={props.labelFor}
						data-sb-literal-text="question-field-label"
						className="min-w-0 text-xs font-medium whitespace-pre-wrap wrap-anywhere text-muted-foreground"
					>
						{visibleLiteralText(props.label)}
					</label>
				) : (
					<span
						id={props.labelId}
						data-sb-literal-text="question-field-label"
						className="min-w-0 text-xs font-medium whitespace-pre-wrap wrap-anywhere text-muted-foreground"
					>
						{visibleLiteralText(props.label)}
					</span>
				)}
				{props.hint !== undefined ? (
					<span className="shrink-0 text-xs text-faint-foreground">{props.hint}</span>
				) : null}
			</div>
			{props.description !== undefined ? (
				<LiteralText place="question-field-description" text={props.description} look="hint" />
			) : null}
		</div>
	);
}

function QuestionChoiceRow(props: {
	readonly label: string;
	readonly selected: boolean;
	readonly disabled: boolean;
	readonly selectionMode: 'single' | 'multi';
	readonly keyShortcut: string | undefined;
	readonly onSelect: () => void;
}): ReactElement {
	return (
		<button
			type="button"
			aria-pressed={props.selected}
			aria-keyshortcuts={props.keyShortcut}
			disabled={props.disabled}
			onClick={props.onSelect}
			className={[
				'flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-sm transition-colors',
				'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
				props.selected ? 'bg-primary/15 text-foreground' : 'text-foreground hover:bg-muted/60',
				props.disabled
					? 'cursor-not-allowed opacity-60'
					: 'cursor-pointer active:bg-control-active/70',
			].join(' ')}
		>
			<span
				aria-hidden="true"
				className={[
					'flex size-4 shrink-0 items-center justify-center border transition-colors',
					props.selectionMode === 'single' ? 'rounded-full' : 'rounded-sm',
					props.selected
						? 'border-primary bg-primary text-primary-foreground'
						: 'border-border-strong bg-background/60',
				].join(' ')}
			>
				{props.selected ? (
					props.selectionMode === 'single' ? (
						<span className="size-1.5 rounded-full bg-current" />
					) : (
						<CheckIcon className="size-3" strokeWidth={2.5} />
					)
				) : null}
			</span>
			<span className="min-w-0 flex-1 break-words font-medium">
				{visibleLiteralText(props.label)}
			</span>
		</button>
	);
}

function readDecidedQuestionAction(request: ProviderQuestionRecord): QuestionAction | undefined {
	if (request.status === 'decided' && request.answerWithheld !== true) return 'submit';
	if (request.status === 'declined') return 'decline';
	if (request.status === 'aborted') return 'abort';
	return undefined;
}

export function ProviderQuestionCard(props: ProviderQuestionCardProps): ReactElement {
	const { request } = props;
	const fieldIdPrefix = useId();
	const [answers, setAnswers] = useState<ProviderQuestionAnswers>({});
	const isTerminal = isTerminalApprovalStatus(request.status);
	const isLocked = isTerminal || props.busy === true;
	const confirmation = useApprovalConfirmation({
		requestId: request.requestId,
		isDecided: isTerminal,
		decidedAction: readDecidedQuestionAction(request),
		collapseDelayMs: props.collapseDelayMs,
	});
	const workspaceId = request.workspaceId;
	const onSelectWorkspace =
		workspaceId === undefined || props.onSelectWorkspace === undefined
			? undefined
			: (): void => props.onSelectWorkspace?.(workspaceId);
	const answerStates = request.offer.fields.map((field) =>
		readQuestionFieldAnswerState(field, answers[field.fieldId]),
	);
	const excessBytes = questionAnswerExcessBytes(
		encodeQuestionAnswer(request.offer.fields, answers).answer,
	);
	const cannotSubmit =
		excessBytes > 0 ||
		request.offer.fields.some(
			(field, index) =>
				answerStates[index] === 'invalid' || (field.required && answerStates[index] !== 'valid'),
		);
	const pane = props.surface === 'pane';
	const settled = isTerminal && confirmation.confirmedAction === undefined;
	const appearance = requestPresentation(request);
	const outcomeLabel = appearance.label;
	const statusText = isTerminal ? outcomeLabel : 'Question';

	const setAnswer = (fieldId: number, value: string): void => {
		if (isLocked) return;
		setAnswers((prev) => ({ ...prev, [fieldId]: value }));
	};

	function renderField(field: QuestionField): ReactElement {
		const fieldElementId = `${fieldIdPrefix}-field-${String(field.fieldId)}`;
		const answer = answers[field.fieldId];
		switch (field.kind) {
			case 'text':
			case 'number': {
				const invalid = readQuestionFieldAnswerState(field, answer) === 'invalid';
				return (
					<div key={field.fieldId} className="flex flex-col gap-1.5">
						<QuestionFieldHeading
							label={field.label}
							description={field.description}
							labelFor={fieldElementId}
						/>
						<Input
							id={fieldElementId}
							value={answer ?? ''}
							required={field.required}
							disabled={isLocked}
							inputMode={field.kind === 'number' ? 'decimal' : undefined}
							aria-invalid={invalid ? true : undefined}
							placeholder={field.kind === 'number' ? 'Enter a number…' : 'Enter answer…'}
							onChange={(event): void => {
								setAnswer(field.fieldId, event.target.value);
							}}
						/>
					</div>
				);
			}
			case 'boolean':
			case 'singleChoice': {
				const labelElementId = `${fieldElementId}-label`;
				return (
					<div key={field.fieldId} className="flex flex-col gap-1.5">
						<QuestionFieldHeading
							label={field.label}
							description={field.description}
							labelId={labelElementId}
						/>
						<div
							role="group"
							aria-labelledby={labelElementId}
							className="flex flex-col divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-input"
						>
							{listChoiceButtons(field).map((choice) => {
								const isSelected = answer === choice.value;
								return (
									<QuestionChoiceRow
										key={choice.value}
										label={choice.label}
										selected={isSelected}
										disabled={isLocked}
										selectionMode="single"
										keyShortcut={
											choice.optionNumber === undefined ? undefined : String(choice.optionNumber)
										}
										onSelect={(): void => {
											setAnswer(field.fieldId, choice.value);
										}}
									/>
								);
							})}
						</div>
					</div>
				);
			}
			case 'multiChoice': {
				const labelElementId = `${fieldElementId}-label`;
				const selected = readMultiChoiceAnswer(answer);
				const atMaximum = selected.length >= multiChoiceSelectionBounds(field).max;
				return (
					<div key={field.fieldId} className="flex flex-col gap-1.5">
						<QuestionFieldHeading
							label={field.label}
							description={field.description}
							labelId={labelElementId}
							hint={formatMultiChoiceHint(field)}
						/>
						<div
							role="group"
							aria-labelledby={labelElementId}
							className="flex flex-col divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-input"
						>
							{field.options.map((option) => {
								const isSelected = selected.includes(option.optionId);
								return (
									<QuestionChoiceRow
										key={option.optionId}
										label={option.label}
										selected={isSelected}
										disabled={isLocked || (!isSelected && atMaximum)}
										selectionMode="multi"
										keyShortcut={String(option.optionId)}
										onSelect={(): void => {
											setAnswer(field.fieldId, toggleMultiChoiceAnswer(answer, option.optionId));
										}}
									/>
								);
							})}
						</div>
					</div>
				);
			}
			default:
				return assertNever(field);
		}
	}

	const statusVariant = appearance.variant;
	const StatusIcon = isTerminal ? appearance.Icon : HelpCircleIcon;
	const statusBadge = (
		<StatusBadge tone={statusVariant}>
			<StatusIcon className="size-3.5" aria-hidden="true" />
			<span>{statusText}</span>
		</StatusBadge>
	);
	return (
		<ApprovalCardSurface
			surface={props.surface}
			data-sb-approval-card={request.requestId}
			data-sb-approval-kind="providerQuestion"
			data-sb-approval-status={request.status}
		>
			<ApprovalCardDetails
				surface={props.surface}
				keepDecidedExpanded={props.keepDecidedExpanded}
				outcomeDetail={props.outcomeDetail}
				key={request.requestId}
				requestId={request.requestId}
				detailsExpanded={props.detailsExpanded}
				onDetailsExpandedChange={props.onDetailsExpandedChange}
				collapsePhase={confirmation.collapsePhase}
				decided={
					isTerminal
						? {
								appearance,
								outcomeLabel,
								status: statusBadge,
								workspace:
									request.workspace === undefined ? null : (
										<Badge variant="info" mono>
											<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
											<span
												className={decidedWorkspaceLabelClass(props.keepDecidedExpanded)}
												title={request.workspace}
											>
												{request.workspace}
											</span>
										</Badge>
									),
								decidedAt: request.decidedAt,
								summary: visibleLiteralText(request.offer.prompt),
							}
						: undefined
				}
				waitingHeader={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex flex-wrap items-center gap-1.5">
							{statusBadge}
							<ApprovalOriginBadges
								workspace={request.workspace}
								onSelectWorkspace={onSelectWorkspace}
								originKind={request.originKind}
								machineId={request.machineId}
							/>
						</div>
						<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
					</div>
				}
			>
				<div className={pane ? 'flex flex-col gap-4' : 'flex flex-col gap-3.5 pt-3.5'}>
					{!pane && isTerminal && confirmation.collapsePhase !== 'confirming' ? (
						<ApprovalOriginBadges
							workspace={undefined}
							originKind={request.originKind}
							machineId={request.machineId}
						/>
					) : null}
					<LiteralText place="question-prompt" text={request.offer.prompt} look="title" />
					{props.metaLine}

					{request.offer.fields.length > 1 ? (
						<div
							data-sb-question-well="multi-field"
							className="flex flex-col gap-3.5 rounded-lg border border-border-subtle bg-input/60 p-3.5"
						>
							{request.offer.fields.map(renderField)}
						</div>
					) : (
						<div className="flex flex-col gap-3">{request.offer.fields.map(renderField)}</div>
					)}

					{excessBytes > 0 && !isTerminal ? (
						<p
							role="alert"
							data-sb-question-answer-too-long=""
							className="text-xs wrap-anywhere text-destructive"
						>
							{`Your answer is ${excessBytes.toLocaleString('en-US')} ${excessBytes === 1 ? 'byte' : 'bytes'} too long to send. All answers together can be at most 128 KiB. Shorten them to submit.`}
						</p>
					) : null}

					{settled && !pane && !props.keepDecidedExpanded ? (
						<p className="text-xs wrap-anywhere text-muted-foreground">
							Decision receipt · {statusText} ·{' '}
							<span className="font-mono">{request.requestId}</span>
						</p>
					) : null}
					{!settled ? (
						// Abort alone on the left, as on a tool approval; Decline and Submit on the right.
						<div
							className={
								pane
									? 'flex flex-nowrap items-center justify-between gap-1.5 overflow-x-auto border-t border-border-subtle pt-3'
									: 'flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3'
							}
						>
							<div className="flex items-center gap-2">
								{props.onAbort !== undefined ? (
									<ConfirmActionButton
										type="button"
										size="sm"
										variant="destructive"
										tone="destructive"
										state={confirmation.stateFor('abort')}
										confirmedLabel="Aborted"
										disabled={isLocked}
										onClick={(): void => {
											if (isLocked) return;
											confirmation.selectAction('abort');
											props.onAbort?.(request.requestId);
										}}
									>
										<SquareIcon
											className={
												pane ? 'hidden size-3 fill-current @lg:block' : 'size-3 fill-current'
											}
											aria-hidden="true"
										/>
										<span>Abort</span>
									</ConfirmActionButton>
								) : null}
							</div>

							<div
								className={
									pane
										? 'flex flex-nowrap items-center justify-end gap-1.5'
										: 'flex flex-wrap items-center justify-end gap-2'
								}
							>
								<ConfirmActionButton
									type="button"
									size="sm"
									variant="destructive-outline"
									tone="destructive"
									state={confirmation.stateFor('decline')}
									confirmedLabel="Declined"
									disabled={isLocked}
									onClick={(): void => {
										if (isLocked) return;
										confirmation.selectAction('decline');
										props.onDecline(request.requestId);
									}}
								>
									<XIcon
										className={pane ? 'hidden size-3.5 @lg:block' : 'size-3.5'}
										aria-hidden="true"
									/>
									<span>Decline</span>
								</ConfirmActionButton>
								<ConfirmActionButton
									type="button"
									size="sm"
									state={confirmation.stateFor('submit')}
									confirmedLabel="Sent"
									disabled={isLocked || cannotSubmit}
									onClick={(): void => {
										if (isLocked || cannotSubmit) return;
										confirmation.selectAction('submit');
										props.onSubmit(request.requestId, answers);
									}}
								>
									<SendIcon
										className={pane ? 'hidden size-3.5 @lg:block' : 'size-3.5'}
										aria-hidden="true"
									/>
									<span>Submit answer</span>
								</ConfirmActionButton>
							</div>
						</div>
					) : null}
				</div>
			</ApprovalCardDetails>
		</ApprovalCardSurface>
	);
}
