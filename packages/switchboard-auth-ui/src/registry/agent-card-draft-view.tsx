import {
	TrustedDestructiveConfirmDialog,
	type TrustedDestructiveTarget,
} from '@agent-collaboration/switchboard-genui';
import type {
	CardActionDeclaration,
	CardDeclaration,
	CardFieldDeclaration,
	DraftFieldMap,
} from '@agent-collaboration/switchboard-genui/card-declarations';
import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { ArmedActionButton } from '@agent-collaboration/switchboard-ui/ui/armed-action-button';
import { Button, type ButtonProps } from '@agent-collaboration/switchboard-ui/ui/button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { Textarea } from '@agent-collaboration/switchboard-ui/ui/textarea';
import {
	AlertCircleIcon,
	AlertTriangleIcon,
	RefreshCwIcon,
	PlusIcon,
	Trash2Icon,
	XIcon,
} from 'lucide-react';
import { useId, useState, type ReactElement } from 'react';

import { FilledByAgentIcon } from './filled-by-agent-icon';

/** Where the draft's commit stands (program-design `CardDraft.phase`). */
export type AgentCardDraftPhase = 'ready' | 'committing' | 'unconfirmed' | 'no-longer-available';

function settlementMessage(cardKind: string, settling: boolean): string {
	const result =
		cardKind === 'createWorkspace'
			? 'the workspace was created'
			: cardKind === 'removePasskey'
				? 'the passkey was removed'
				: 'the change completed';
	return settling ? `Checking whether ${result}…` : `We couldn’t confirm whether ${result}.`;
}

export interface AgentCardDraftViewProps {
	readonly armDelayMs?: number;
	readonly declaration: CardDeclaration;
	readonly fields: DraftFieldMap;
	readonly phase: AgentCardDraftPhase;
	/** While the agent's answer streams: every field is read-only and no action can be pressed (D31). */
	readonly readOnly: boolean;
	/** The action the agent prepared; highlighted only, it never presses itself (R9, R12). */
	readonly preparedActionId: string | null;
	/** The action whose commit is in flight, shown with a spinner while committing. */
	readonly committingActionId: string | null;
	/** The last commit's error; the draft keeps its values so the person can retry or cancel. */
	readonly lastCommitError: string | null;
	/** What a destructive action acts on, resolved only by id against the trusted records below. */
	readonly destructiveTargetId: string | null;
	readonly trustedDestructiveTargets?: readonly TrustedDestructiveTarget[];
	readonly settling?: boolean;
	readonly incomingFieldIds?: readonly string[];
	/** The person edited a field; the parent records it as theirs, clearing that field's icon. */
	readonly onFieldChange: (fieldId: string, value: string) => void;
	/** The person pressed an action (after the trusted dialog, for a destructive one). */
	readonly onActionPress: (actionId: string) => void;
	readonly onCheckAgain: () => void;
	readonly onCancel: () => void;
}

const noTrustedTargets: readonly TrustedDestructiveTarget[] = [];

function actionVariant(
	action: CardActionDeclaration,
	preparedActionId: string | null,
): NonNullable<ButtonProps['variant']> {
	const prepared = action.actionId === preparedActionId;
	if (action.destructive) return prepared ? 'destructive-solid' : 'destructive';
	return preparedActionId === null || prepared ? 'default' : 'outline';
}

function DraftField(props: {
	readonly field: CardFieldDeclaration;
	readonly inputId: string;
	readonly incoming: boolean;
	readonly fields: DraftFieldMap;
	readonly readOnly: boolean;
	readonly onFieldChange: (fieldId: string, value: string) => void;
}): ReactElement {
	const { field, inputId } = props;
	const current = Object.hasOwn(props.fields, field.fieldId)
		? props.fields[field.fieldId]
		: undefined;
	const filled = current?.filledBy === 'agent';
	const value = current?.value ?? '';
	const placeholder = field.placeholder === undefined ? {} : { placeholder: field.placeholder };
	return (
		<div
			data-sb-card-field={field.fieldId}
			data-agent-filled={filled ? '' : undefined}
			className="flex flex-col gap-1.5"
		>
			<div className="flex items-center justify-between gap-2">
				<label htmlFor={inputId} className="text-xs font-medium text-muted-foreground">
					{field.label}
				</label>
				<span
					data-agent-field-incoming={props.incoming ? '' : undefined}
					data-field-id={field.fieldId}
					className={
						props.incoming
							? 'inline-flex h-4 items-center motion-safe:animate-pulse'
							: 'inline-flex h-4 items-center'
					}
				>
					{filled ? <FilledByAgentIcon /> : null}
				</span>
			</div>
			{field.multiline === true ? (
				<Textarea
					id={inputId}
					rows={2}
					value={value}
					readOnly={props.readOnly}
					{...placeholder}
					onChange={(event): void => {
						props.onFieldChange(field.fieldId, event.target.value);
					}}
				/>
			) : (
				<Input
					id={inputId}
					value={value}
					readOnly={props.readOnly}
					{...(field.secret ? { type: 'password', autoComplete: 'off' } : {})}
					{...placeholder}
					onChange={(event): void => {
						props.onFieldChange(field.fieldId, event.target.value);
					}}
				/>
			)}
		</div>
	);
}

/**
 * Any declared card as a draft: each field with the filled-by-agent icon beside the values the
 * agent set (R11), and the card's own action buttons, which only the person presses (R9). A
 * destructive action opens the trusted confirmation dialog first. While the commit's outcome is
 * unknown the card offers Check again and reports when a check is active; once its target is gone it offers
 * only Cancel (R19, R6).
 */
export function AgentCardDraftView(props: AgentCardDraftViewProps): ReactElement {
	const idPrefix = useId();
	const [pendingDestructiveAction, setPendingDestructiveAction] =
		useState<CardActionDeclaration | null>(null);
	const { declaration, phase } = props;
	const fieldsReadOnly = props.readOnly || phase !== 'ready';
	const actionsDisabled = props.readOnly || phase !== 'ready';

	return (
		<section
			aria-label={declaration.title}
			data-sb-card-kind={declaration.cardKind}
			data-sb-card-phase={phase}
			className="flex min-w-0 flex-col gap-3 rounded-xl border border-wb-border-selected bg-elevated px-4 py-3.5"
		>
			<div>
				<h3 className="text-sm font-semibold text-foreground">{declaration.title}</h3>
				{declaration.cardKind === 'createWorkspace' ? (
					<p className="text-xs text-muted-foreground">
						Organize machines, policies, and approvals.
					</p>
				) : null}
			</div>

			{phase === 'unconfirmed' ? (
				<Alert variant="info">
					<RefreshCwIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
					<AlertDescription>
						{settlementMessage(declaration.cardKind, props.settling === true)}
					</AlertDescription>
				</Alert>
			) : null}
			{phase === 'no-longer-available' ? (
				<Alert variant="warning">
					<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
					<div>
						<AlertTitle>No longer available</AlertTitle>
						<AlertDescription>
							This item is no longer available. Select Cancel to close the draft.
						</AlertDescription>
					</div>
				</Alert>
			) : null}
			{props.lastCommitError === null ? null : (
				<Alert variant="destructive">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
					<div>
						<AlertTitle>
							{declaration.cardKind === 'createWorkspace'
								? 'Couldn’t create workspace'
								: declaration.cardKind === 'removePasskey'
									? 'Couldn’t remove passkey'
									: 'Couldn’t complete this change'}
						</AlertTitle>
						<AlertDescription>{props.lastCommitError}</AlertDescription>
					</div>
				</Alert>
			)}

			<div className="flex flex-col gap-3">
				{declaration.fields.map((field) => (
					<DraftField
						key={field.fieldId}
						field={field}
						incoming={props.incomingFieldIds?.includes(field.fieldId) === true}
						inputId={`${idPrefix}-${field.fieldId}`}
						fields={props.fields}
						readOnly={fieldsReadOnly}
						onFieldChange={props.onFieldChange}
					/>
				))}
			</div>

			<div className="flex flex-wrap items-center justify-end gap-2">
				<Button
					type="button"
					variant="outline"
					disabled={phase === 'committing'}
					onClick={props.onCancel}
				>
					<XIcon aria-hidden="true" />
					<span>Cancel</span>
				</Button>
				{phase === 'unconfirmed' ? (
					<Button
						type="button"
						variant="outline"
						disabled={props.settling === true}
						onClick={props.onCheckAgain}
					>
						{props.settling ? <Spinner /> : <RefreshCwIcon aria-hidden="true" />}
						<span>Check again</span>
					</Button>
				) : null}
				{declaration.actions.map((action) =>
					action.destructive ? (
						<ArmedActionButton
							key={action.actionId}
							label={action.label}
							armedLabel={`Confirm ${action.label.toLowerCase()}`}
							pendingLabel="Working…"
							confirmedLabel="Confirmed"
							variant={actionVariant(action, props.preparedActionId)}
							armedVariant="destructive-solid"
							tone="destructive"
							icon={<Trash2Icon className="size-3.5" aria-hidden="true" />}
							armedIcon={<AlertTriangleIcon className="size-3.5" aria-hidden="true" />}
							{...(props.armDelayMs === undefined ? {} : { armDelayMs: props.armDelayMs })}
							pending={phase === 'committing' && props.committingActionId === action.actionId}
							disabled={actionsDisabled}
							data-sb-action-id={action.actionId}
							data-sb-prepared-action={
								action.actionId === props.preparedActionId ? 'true' : 'false'
							}
							onConfirm={(): void => setPendingDestructiveAction(action)}
						/>
					) : (
						<Button
							key={action.actionId}
							type="button"
							variant={actionVariant(action, props.preparedActionId)}
							disabled={actionsDisabled}
							data-sb-action-id={action.actionId}
							data-sb-prepared-action={
								action.actionId === props.preparedActionId ? 'true' : 'false'
							}
							onClick={(): void => {
								if (!actionsDisabled) props.onActionPress(action.actionId);
							}}
						>
							{phase === 'committing' && props.committingActionId === action.actionId ? (
								<Spinner />
							) : declaration.cardKind === 'createWorkspace' && action.actionId === 'create' ? (
								<PlusIcon aria-hidden="true" />
							) : null}
							<span>{action.label}</span>
						</Button>
					),
				)}
			</div>

			{pendingDestructiveAction === null ? null : (
				<TrustedDestructiveConfirmDialog
					open
					targetId={props.destructiveTargetId}
					trustedTargets={props.trustedDestructiveTargets ?? noTrustedTargets}
					actionHeading={pendingDestructiveAction.label}
					defaultConsequence="This can’t be undone."
					confirmActionLabel={pendingDestructiveAction.label}
					{...(declaration.cardKind === 'removePasskey'
						? {
								consequences: [
									'This passkey stops working for sign-in.',
									'You cannot use it to confirm owner actions.',
								] satisfies [string, ...string[]],
								reversibility:
									'Register a new passkey in Security to use passkey sign-in on this device again.',
							}
						: {})}
					onCancel={(): void => {
						setPendingDestructiveAction(null);
					}}
					onConfirm={(): void => {
						const confirmed = pendingDestructiveAction;
						setPendingDestructiveAction(null);
						if (!actionsDisabled) props.onActionPress(confirmed.actionId);
					}}
				/>
			)}
		</section>
	);
}
