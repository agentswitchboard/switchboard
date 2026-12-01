import type { ActionHandler } from '@json-render/core';
import { defineRegistry, type ComponentRegistry } from '@json-render/react';
import { AlertCircleIcon, InfoIcon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

import { switchboardCatalog, type SwitchboardDestination } from '../catalog/switchboard-catalog';
import { Alert, AlertDescription, AlertTitle } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

export interface SwitchboardComposerCallbacks {
	readonly onClear: () => void;
	readonly onClarify: (choiceId: string) => void;
	readonly onDiscardProposal: (proposalId: string) => void;
	readonly onSubmitWorkspace: (input: {
		readonly proposalId: string;
		readonly name: string;
		readonly description: string;
	}) => void;
	/** Receives `navigation.open`'s destination. Without it, that action does nothing. */
	readonly onOpenDestination?: (destination: SwitchboardDestination) => void;
}

/** Component renderers for `<Renderer>` and catalog action handlers for `<ActionProvider>`. */
export interface SwitchboardRegistry {
	readonly registry: ComponentRegistry;
	readonly actionHandlers: Readonly<Record<string, ActionHandler>>;
}

function EditableWorkspaceProposalView(props: {
	readonly proposalId: string;
	readonly initialName: string;
	readonly initialDescription: string;
	readonly confirmLabel: string;
	readonly onDiscard: (proposalId: string) => void;
	readonly onSubmit: (input: {
		readonly proposalId: string;
		readonly name: string;
		readonly description: string;
	}) => void;
}): ReactElement {
	const [name, setName] = useState(props.initialName);
	const [description, setDescription] = useState(props.initialDescription);

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
				<div className="flex flex-col gap-1.5">
					<label
						htmlFor={`proposal-name-${props.proposalId}`}
						className="text-xs font-medium text-muted-foreground"
					>
						Name
					</label>
					<Input
						id={`proposal-name-${props.proposalId}`}
						value={name}
						onChange={(event): void => {
							setName(event.target.value);
						}}
					/>
				</div>
				<div className="flex flex-col gap-1.5">
					<label
						htmlFor={`proposal-desc-${props.proposalId}`}
						className="text-xs font-medium text-muted-foreground"
					>
						Description
					</label>
					<Input
						id={`proposal-desc-${props.proposalId}`}
						value={description}
						onChange={(event): void => {
							setDescription(event.target.value);
						}}
					/>
				</div>
			</div>
			<div className="flex items-center justify-end gap-2">
				<Button
					type="button"
					variant="secondary"
					onClick={(): void => {
						props.onDiscard(props.proposalId);
					}}
				>
					Discard
				</Button>
				<Button
					type="button"
					onClick={(): void => {
						props.onSubmit({
							proposalId: props.proposalId,
							name: name.trim() || props.initialName,
							description: description.trim(),
						});
					}}
				>
					{props.confirmLabel}
				</Button>
			</div>
		</div>
	);
}

/**
 * Creates the @json-render/react registry bound exclusively to Switchboard Base UI primitives,
 * plus the catalog's action handlers for `<ActionProvider handlers>`.
 *
 * `SectionStack` emits `close` from its Close button: a spec that binds `on.close` to a catalog
 * action runs that action; an unbound Close clears the composed view.
 */
export function createSwitchboardRegistry(
	callbacks: SwitchboardComposerCallbacks,
): SwitchboardRegistry {
	const { registry, handlers } = defineRegistry(switchboardCatalog, {
		components: {
			SectionStack: ({ props, children, on }): ReactElement => {
				const closeEvent = on('close');
				return (
					<section className="sb-composed-surface flex flex-col gap-3.5 rounded-xl border border-primary/30 p-5">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="flex flex-wrap items-center gap-2">
								<Badge variant={props.badgeTone}>{props.badgeLabel}</Badge>
								<h3 className="text-sm font-semibold text-foreground">{props.title}</h3>
							</div>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={closeEvent.bound ? closeEvent.emit : callbacks.onClear}
							>
								Close
							</Button>
						</div>
						{props.subtitle !== undefined ? (
							<p className="text-xs text-muted-foreground">{props.subtitle}</p>
						) : null}
						{children}
					</section>
				);
			},
			ClarifyChoices: ({ props }): ReactElement => (
				<div className="flex flex-col gap-2.5">
					<p className="text-xs text-muted-foreground">{props.question}</p>
					<div className="flex flex-wrap gap-2">
						{props.choices.map((choice) => (
							<Button
								key={choice.id}
								type="button"
								variant={choice.tone === 'destructive' ? 'destructive' : 'secondary'}
								size="sm"
								onClick={(): void => {
									callbacks.onClarify(choice.id);
								}}
							>
								{choice.label}
							</Button>
						))}
					</div>
				</div>
			),
			EditableWorkspaceProposal: ({ props }): ReactElement => (
				<EditableWorkspaceProposalView
					proposalId={props.proposalId}
					initialName={props.initialName}
					initialDescription={props.initialDescription}
					confirmLabel={props.confirmLabel}
					onDiscard={callbacks.onDiscardProposal}
					onSubmit={callbacks.onSubmitWorkspace}
				/>
			),
			StatusNotice: ({ props }): ReactElement => (
				<Alert variant={props.tone}>
					{props.tone === 'info' ? (
						<InfoIcon className="mt-0.5 size-4 shrink-0 text-primary-text" />
					) : (
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-warning" />
					)}
					<div>
						<AlertTitle>{props.title}</AlertTitle>
						<AlertDescription>{props.detail}</AlertDescription>
					</div>
				</Alert>
			),
		},
		actions: {
			'composer.clarify': async (params): Promise<void> => {
				if (params !== undefined) {
					callbacks.onClarify(params.choiceId);
				}
			},
			'composer.clear': async (): Promise<void> => {
				callbacks.onClear();
			},
			'proposal.discard': async (params): Promise<void> => {
				if (params !== undefined) {
					callbacks.onDiscardProposal(params.proposalId);
				}
			},
			'proposal.submitWorkspace': async (params): Promise<void> => {
				if (params !== undefined) {
					callbacks.onSubmitWorkspace(params);
				}
			},
			'navigation.open': async (params): Promise<void> => {
				if (params !== undefined) {
					callbacks.onOpenDestination?.(params.destination);
				}
			},
		},
	});
	// The handlers never touch @json-render state, so they need neither a setter nor a snapshot.
	const actionHandlers = handlers(
		() => undefined,
		() => ({}),
	);
	return { registry, actionHandlers };
}
