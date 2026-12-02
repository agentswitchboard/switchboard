import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { HelpCircleIcon } from 'lucide-react';
import { useId, useState, type ReactElement } from 'react';

import { ApprovalOriginBadges } from './approval-request-badges';
import type {
	ApprovalRequestRecord,
	ApprovalRequestStatus,
	QuestionField,
} from './approval-schema';

type ProviderQuestionRecord = Extract<ApprovalRequestRecord, { readonly kind: 'providerQuestion' }>;

/** Answers keyed by `fieldId`. Boolean fields answer `'true'` or `'false'`; choices their `optionId`. */
export type ProviderQuestionAnswers = Readonly<Record<number, string>>;

export interface ProviderQuestionCardProps {
	readonly request: ProviderQuestionRecord;
	readonly onSubmit: (requestId: string, values: ProviderQuestionAnswers) => void;
	readonly onDecline: (requestId: string) => void;
}

interface QuestionChoiceButton {
	readonly value: string;
	readonly label: string;
}

const BOOLEAN_CHOICES: readonly QuestionChoiceButton[] = [
	{ value: 'true', label: 'Yes' },
	{ value: 'false', label: 'No' },
];

function assertNever(value: never): never {
	throw new Error(`Unhandled provider question variant: ${JSON.stringify(value)}`);
}

function formatQuestionStatusLabel(status: ApprovalRequestStatus): string {
	switch (status) {
		case 'waiting':
			return 'Question';
		case 'decided':
			return 'Answered';
		case 'declined':
			return 'Declined';
		case 'aborted':
			return 'Aborted';
		case 'timedOut':
			return 'Timed out';
		default:
			return assertNever(status);
	}
}

function isQuestionFieldAnswered(field: QuestionField, answer: string | undefined): boolean {
	switch (field.kind) {
		case 'text':
			return (answer ?? '').trim().length > 0;
		case 'boolean':
		case 'singleChoice':
			return answer !== undefined;
		default:
			return assertNever(field);
	}
}

function listChoiceButtons(
	field: Exclude<QuestionField, { readonly kind: 'text' }>,
): readonly QuestionChoiceButton[] {
	switch (field.kind) {
		case 'boolean':
			return BOOLEAN_CHOICES;
		case 'singleChoice':
			return field.options.map((option) => ({
				value: String(option.optionId),
				label: option.label,
			}));
		default:
			return assertNever(field);
	}
}

export function ProviderQuestionCard(props: ProviderQuestionCardProps): ReactElement {
	const { request } = props;
	const fieldIdPrefix = useId();
	const [answers, setAnswers] = useState<ProviderQuestionAnswers>({});
	const isWaiting = request.status === 'waiting';
	const hasUnansweredRequiredField = request.offer.fields.some(
		(field) => field.required && !isQuestionFieldAnswered(field, answers[field.fieldId]),
	);
	const statusVariant =
		request.status === 'waiting'
			? 'accent'
			: request.status === 'decided'
				? 'positive'
				: 'destructive';

	const setAnswer = (fieldId: number, value: string): void => {
		setAnswers((prev) => ({ ...prev, [fieldId]: value }));
	};

	return (
		<Card emphasis="strong" padding="md">
			<div className="flex flex-col gap-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-1.5">
						<Badge variant={statusVariant}>
							<HelpCircleIcon className="size-3.5" />
							<span>{formatQuestionStatusLabel(request.status)}</span>
						</Badge>
						<ApprovalOriginBadges workspace={request.workspace} machineId={request.machineId} />
					</div>
					<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
				</div>

				<p className="text-sm font-medium text-foreground">{request.offer.prompt}</p>

				<div className="flex flex-col gap-3">
					{request.offer.fields.map((field) => {
						const fieldElementId = `${fieldIdPrefix}-field-${String(field.fieldId)}`;
						const answer = answers[field.fieldId];
						if (field.kind === 'text') {
							return (
								<div key={field.fieldId} className="flex flex-col gap-1.5">
									<label
										htmlFor={fieldElementId}
										className="text-xs font-medium text-muted-foreground"
									>
										{field.label}
									</label>
									<Input
										id={fieldElementId}
										value={answer ?? ''}
										required={field.required}
										disabled={!isWaiting}
										placeholder={field.description ?? 'Enter answer…'}
										onChange={(event): void => {
											setAnswer(field.fieldId, event.target.value);
										}}
									/>
								</div>
							);
						}
						const labelElementId = `${fieldElementId}-label`;
						return (
							<div key={field.fieldId} className="flex flex-col gap-1.5">
								<span id={labelElementId} className="text-xs font-medium text-muted-foreground">
									{field.label}
								</span>
								<div role="group" aria-labelledby={labelElementId} className="flex flex-wrap gap-2">
									{listChoiceButtons(field).map((choice) => {
										const isSelected = answer === choice.value;
										return (
											<Button
												key={choice.value}
												type="button"
												size="sm"
												variant={isSelected ? 'default' : 'secondary'}
												aria-pressed={isSelected}
												disabled={!isWaiting}
												onClick={(): void => {
													setAnswer(field.fieldId, choice.value);
												}}
											>
												{choice.label}
											</Button>
										);
									})}
								</div>
							</div>
						);
					})}
				</div>

				<div className="flex items-center justify-between gap-2">
					<span className="font-mono text-xs text-faint-foreground">{request.requestId}</span>
					<div className="flex items-center gap-2">
						<Button
							type="button"
							size="sm"
							variant="destructive"
							disabled={!isWaiting}
							onClick={(): void => {
								props.onDecline(request.requestId);
							}}
						>
							Decline
						</Button>
						<Button
							type="button"
							size="sm"
							disabled={!isWaiting || hasUnansweredRequiredField}
							onClick={(): void => {
								props.onSubmit(request.requestId, answers);
							}}
						>
							Submit answer
						</Button>
					</div>
				</div>
			</div>
		</Card>
	);
}
