import {
	resolveTrustedTargetById,
	type TrustedDestructiveTarget,
} from '@agent-collaboration/switchboard-genui';
import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@agent-collaboration/switchboard-ui/ui/table';
import { Textarea } from '@agent-collaboration/switchboard-ui/ui/textarea';
import type { ActionHandler } from '@json-render/core';
import { defineRegistry, type ComponentRegistry } from '@json-render/react';
import {
	AlertCircleIcon,
	AlertTriangleIcon,
	ArrowUpRightIcon,
	FolderPlusIcon,
	InfoIcon,
	KeyRoundIcon,
	Trash2Icon,
	XIcon,
} from 'lucide-react';
import { useState, type ReactElement } from 'react';

import {
	switchboardCatalog,
	type ComposerDestination,
	type KnownPasskeySummary,
	type KnownWorkspaceSummary,
	type SwitchboardProposalPayload,
} from '../catalog/switchboard-catalog';

export interface ComposerApprovalSummaryItem {
	readonly id: string;
	readonly kind: 'machine-login';
	readonly title: string;
	readonly workspaceId?: string;
	readonly subtitle?: string;
}

export interface SwitchboardComposerCallbacks {
	readonly onClear: () => void;
	readonly onClarify: (refinedPrompt: string) => void;
	readonly onDiscardProposal: (proposalId: string) => void;
	readonly onSubmitProposal: (input: {
		readonly proposalId: string;
		readonly payload: SwitchboardProposalPayload;
		readonly advisoryTitle: string;
		readonly confirmLabel: string;
	}) => void;
	readonly onUpdateProposalPayload?: (payload: SwitchboardProposalPayload) => void;
	/** Receives `navigation.open`'s destination. Without it, that action does nothing. */
	readonly onOpenDestination?: (destination: ComposerDestination) => void;
	/** Trusted passkey records from client state; used to resolve `removePasskey` strictly by ID. */
	readonly knownPasskeys?: readonly KnownPasskeySummary[];
	/** Trusted workspace records from client state; used to display friendly workspace names. */
	readonly knownWorkspaces?: readonly KnownWorkspaceSummary[];
	/** Pending approvals rendered by `ApprovalSummaryList`. */
	readonly pendingApprovals?: readonly ComposerApprovalSummaryItem[];
	/** Active organization name for concise proposal metadata lines. */
	readonly organizationName?: string;
	/** When rendering a proposal surface, swaps SectionStack's Close icon for a clean badge. */
	readonly proposalBadge?: 'proposal' | 'destructive' | null;
	/** Active proposal state when managed externally (e.g. preserving edits across retryable failures). */
	readonly activeProposalPayload?: SwitchboardProposalPayload | null;
	readonly activeProposalError?: string | null;
	readonly activeProposalSubmitting?: boolean;
}

export interface SwitchboardRegistry {
	readonly registry: ComponentRegistry;
	readonly actionHandlers: Readonly<Record<string, ActionHandler>>;
}

function CreateWorkspaceProposalFields(props: {
	readonly proposalId: string;
	readonly initialName: string;
	readonly initialDescription: string;
	readonly advisoryTitle: string;
	readonly confirmLabel: string;
	readonly organizationName?: string;
	readonly errorMessage: string | null;
	readonly submitting: boolean;
	readonly onUpdate?: (payload: SwitchboardProposalPayload) => void;
	readonly onDiscard: (proposalId: string) => void;
	readonly onSubmit: (input: {
		readonly proposalId: string;
		readonly payload: SwitchboardProposalPayload;
		readonly advisoryTitle: string;
		readonly confirmLabel: string;
	}) => void;
}): ReactElement {
	const [name, setName] = useState(props.initialName);
	const [description, setDescription] = useState(props.initialDescription);

	return (
		<div className="flex flex-col gap-3.5">
			{props.errorMessage === null ? null : (
				<Alert variant="warning">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
					<div>
						<AlertTitle>Could not submit proposal</AlertTitle>
						<AlertDescription>{props.errorMessage}</AlertDescription>
					</div>
				</Alert>
			)}
			<div className="flex flex-col gap-3">
				<div className="flex flex-col gap-1.5">
					<label
						htmlFor={`proposal-name-${props.proposalId}`}
						className="text-xs font-medium text-muted-foreground"
					>
						Workspace name
					</label>
					<Input
						id={`proposal-name-${props.proposalId}`}
						value={name}
						onChange={(event): void => {
							const nextName = event.target.value;
							setName(nextName);
							props.onUpdate?.({
								proposalKind: 'createWorkspace',
								name: nextName,
								description,
							});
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
					<Textarea
						id={`proposal-desc-${props.proposalId}`}
						rows={2}
						value={description}
						onChange={(event): void => {
							const nextDescription = event.target.value;
							setDescription(nextDescription);
							props.onUpdate?.({
								proposalKind: 'createWorkspace',
								name,
								description: nextDescription,
							});
						}}
					/>
				</div>
			</div>
			<p className="text-xs text-faint-foreground">
				{props.organizationName !== undefined && props.organizationName.trim().length > 0
					? `Organization: ${props.organizationName} · Requires 2FA confirmation`
					: 'Requires 2FA confirmation'}
			</p>
			<div className="flex items-center justify-end gap-2">
				<Button
					type="button"
					variant="outline"
					disabled={props.submitting}
					onClick={(): void => {
						props.onDiscard(props.proposalId);
					}}
				>
					<XIcon className="size-3.5" aria-hidden="true" />
					<span>Discard</span>
				</Button>
				<Button
					type="button"
					disabled={props.submitting}
					onClick={(): void => {
						props.onSubmit({
							proposalId: props.proposalId,
							payload: {
								proposalKind: 'createWorkspace',
								name: name.trim() || props.initialName,
								description: description.trim(),
							},
							advisoryTitle: props.advisoryTitle,
							confirmLabel: props.confirmLabel,
						});
					}}
				>
					<FolderPlusIcon className="size-3.5" aria-hidden="true" />
					<span>{props.confirmLabel}</span>
				</Button>
			</div>
		</div>
	);
}

function RemovePasskeyProposalCard(props: {
	readonly proposalId: string;
	readonly passkeyId: string;
	readonly confirmLabel: string;
	readonly knownPasskeys: readonly KnownPasskeySummary[];
	readonly errorMessage: string | null;
	readonly submitting: boolean;
	readonly onDiscard: (proposalId: string) => void;
	readonly onSubmit: (input: {
		readonly proposalId: string;
		readonly payload: SwitchboardProposalPayload;
		readonly advisoryTitle: string;
		readonly confirmLabel: string;
	}) => void;
}): ReactElement {
	const trustedTargets: readonly TrustedDestructiveTarget[] = props.knownPasskeys.map((pk) => ({
		id: pk.id,
		displayName: pk.label,
	}));
	const resolved = resolveTrustedTargetById(props.passkeyId, trustedTargets);

	return (
		<div className="flex flex-col gap-3.5">
			{props.errorMessage === null ? null : (
				<Alert variant="warning">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
					<div>
						<AlertTitle>Could not remove passkey</AlertTitle>
						<AlertDescription>{props.errorMessage}</AlertDescription>
					</div>
				</Alert>
			)}
			{resolved.found ? (
				<div className="flex items-center gap-2.5 rounded-md border border-border-subtle bg-muted/40 p-3 text-sm">
					<KeyRoundIcon className="size-4 shrink-0 text-destructive" aria-hidden="true" />
					<div className="flex min-w-0 flex-col gap-0.5">
						<span className="font-medium text-foreground">{resolved.target.displayName}</span>
						<code className="font-mono text-xs text-muted-foreground">{resolved.target.id}</code>
					</div>
				</div>
			) : (
				<Alert variant="destructive">
					<AlertTriangleIcon
						className="mt-0.5 size-4 shrink-0 text-destructive"
						aria-hidden="true"
					/>
					<div>
						<AlertTitle>Passkey not found in trusted account records</AlertTitle>
						<AlertDescription>
							No passkey matches ID &ldquo;{props.passkeyId}&rdquo;. Removal is disabled.
						</AlertDescription>
					</div>
				</Alert>
			)}
			<div className="flex items-center justify-end gap-2">
				<Button
					type="button"
					variant="outline"
					disabled={props.submitting}
					onClick={(): void => {
						props.onDiscard(props.proposalId);
					}}
				>
					<XIcon className="size-3.5" aria-hidden="true" />
					<span>Discard</span>
				</Button>
				<Button
					type="button"
					variant="destructive"
					disabled={!resolved.found || props.submitting}
					onClick={(): void => {
						if (!resolved.found) {
							return;
						}
						props.onSubmit({
							proposalId: props.proposalId,
							payload: {
								proposalKind: 'removePasskey',
								passkeyId: resolved.target.id,
							},
							advisoryTitle: resolved.target.displayName,
							confirmLabel: props.confirmLabel,
						});
					}}
				>
					<Trash2Icon className="size-3.5" aria-hidden="true" />
					<span>{props.confirmLabel}</span>
				</Button>
			</div>
		</div>
	);
}

export function createSwitchboardRegistry(
	callbacks: SwitchboardComposerCallbacks,
): SwitchboardRegistry {
	const knownPasskeys = callbacks.knownPasskeys ?? [];
	const pendingApprovals = callbacks.pendingApprovals ?? [];
	const activeError = callbacks.activeProposalError ?? null;
	const submitting = callbacks.activeProposalSubmitting ?? false;

	const { registry, handlers } = defineRegistry(switchboardCatalog, {
		components: {
			SectionStack: ({ props, children, on }): ReactElement => {
				const closeEvent = on('close');
				return (
					<section className="sb-composed-surface flex flex-col gap-3.5 rounded-xl border border-primary/30 p-5">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<h3 className="text-sm font-semibold text-foreground">{props.title}</h3>
							{callbacks.proposalBadge === 'proposal' ? (
								<Badge variant="composer">Proposal</Badge>
							) : callbacks.proposalBadge === 'destructive' ? (
								<Badge variant="destructive">Destructive</Badge>
							) : (
								<Button
									type="button"
									variant="ghost-faint"
									size="icon-xs"
									aria-label="Close"
									onClick={closeEvent.bound ? closeEvent.emit : callbacks.onClear}
								>
									<XIcon className="size-3.5" aria-hidden="true" />
								</Button>
							)}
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
					<div className="flex flex-wrap gap-1.5">
						{props.choices.map((choice) => (
							<Button
								key={`${choice.label}:${choice.refinedPrompt}`}
								type="button"
								variant="chip"
								shape="pill"
								size="xs"
								onClick={(): void => {
									callbacks.onClarify(choice.refinedPrompt);
								}}
							>
								<ArrowUpRightIcon className="size-3" aria-hidden="true" />
								<span>{choice.label}</span>
							</Button>
						))}
					</div>
				</div>
			),
			DataTable: ({ props }): ReactElement => (
				<div className="flex flex-col gap-2">
					<h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						{props.title}
					</h4>
					{props.rows.length === 0 ? (
						<p className="rounded-lg border border-border-subtle bg-muted/30 px-3.5 py-3 text-xs text-muted-foreground">
							{props.emptyMessage}
						</p>
					) : (
						<div className="overflow-hidden rounded-lg border border-border-subtle">
							<Table>
								<TableHeader>
									<TableRow>
										{props.columns.map((column) => (
											<TableHead key={column}>{column}</TableHead>
										))}
									</TableRow>
								</TableHeader>
								<TableBody>
									{props.rows.map((row, rowIndex) => (
										<TableRow key={`row-${String(rowIndex)}`}>
											{props.columns.map((column, colIndex) => (
												<TableCell key={`${column}-${String(colIndex)}`}>
													{row[colIndex] ?? ''}
												</TableCell>
											))}
										</TableRow>
									))}
								</TableBody>
							</Table>
						</div>
					)}
				</div>
			),
			EditableProposalCard: ({ props }): ReactElement => {
				const effectivePayload = callbacks.activeProposalPayload ?? props.payload;
				if (effectivePayload.proposalKind === 'createWorkspace') {
					return (
						<CreateWorkspaceProposalFields
							proposalId="prop-create-workspace"
							initialName={effectivePayload.name}
							initialDescription={effectivePayload.description}
							advisoryTitle={props.advisoryTitle}
							confirmLabel={props.confirmLabel}
							{...(callbacks.organizationName === undefined
								? {}
								: { organizationName: callbacks.organizationName })}
							errorMessage={activeError}
							submitting={submitting}
							{...(callbacks.onUpdateProposalPayload === undefined
								? {}
								: { onUpdate: callbacks.onUpdateProposalPayload })}
							onDiscard={callbacks.onDiscardProposal}
							onSubmit={callbacks.onSubmitProposal}
						/>
					);
				}
				return (
					<RemovePasskeyProposalCard
						proposalId={`prop-remove-passkey-${effectivePayload.passkeyId}`}
						passkeyId={effectivePayload.passkeyId}
						confirmLabel={props.confirmLabel}
						knownPasskeys={knownPasskeys}
						errorMessage={activeError}
						submitting={submitting}
						onDiscard={callbacks.onDiscardProposal}
						onSubmit={callbacks.onSubmitProposal}
					/>
				);
			},
			ApprovalSummaryList: ({ props }): ReactElement => {
				const matching = pendingApprovals.filter((item) => {
					if (props.filter === 'machine-login' && item.kind !== 'machine-login') {
						return false;
					}
					if (props.workspaceId !== undefined && item.workspaceId !== props.workspaceId) {
						return false;
					}
					return true;
				});
				const trimmedWorkspaceId = props.workspaceId?.trim();
				const workspaceLabel =
					trimmedWorkspaceId === undefined
						? undefined
						: (callbacks.knownWorkspaces?.find((ws) => ws.id === trimmedWorkspaceId)?.name ??
							(trimmedWorkspaceId.length > 12
								? `…${trimmedWorkspaceId.slice(-8)}`
								: trimmedWorkspaceId));
				return (
					<div className="flex flex-col gap-2">
						<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
							<span>
								Filter:{' '}
								<strong className="text-foreground">
									{props.filter === 'machine-login' ? 'Machine login' : 'All requests'}
								</strong>
								{workspaceLabel === undefined ? null : (
									<span title={trimmedWorkspaceId}>{` · workspace ${workspaceLabel}`}</span>
								)}
							</span>
							<Badge variant={matching.length > 0 ? 'warning' : 'neutral'}>
								{String(matching.length)} pending
							</Badge>
						</div>
						{matching.length === 0 ? (
							<p className="rounded-lg border border-border-subtle bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
								No matching pending approvals.
							</p>
						) : (
							<ul className="flex flex-col gap-2">
								{matching.map((item) => (
									<li
										key={item.id}
										className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-card/50 px-3.5 py-2.5 text-sm"
									>
										<div className="flex flex-col gap-0.5">
											<span className="font-medium text-foreground">{item.title}</span>
											{item.subtitle === undefined ? null : (
												<span className="text-xs text-muted-foreground">{item.subtitle}</span>
											)}
										</div>
										<Badge variant="accent">
											{item.kind === 'machine-login' ? 'Machine login' : item.kind}
										</Badge>
									</li>
								))}
							</ul>
						)}
					</div>
				);
			},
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
					callbacks.onClarify(params.refinedPrompt);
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
			'proposal.submit': async (params): Promise<void> => {
				if (params !== undefined && callbacks.activeProposalPayload != null) {
					callbacks.onSubmitProposal({
						proposalId: params.proposalId,
						payload: callbacks.activeProposalPayload,
						advisoryTitle: 'Proposal',
						confirmLabel: 'Confirm',
					});
				}
			},
			'navigation.open': async (params): Promise<void> => {
				if (params !== undefined) {
					callbacks.onOpenDestination?.(params.destination);
				}
			},
		},
	});
	const actionHandlers = handlers(
		() => undefined,
		() => ({}),
	);
	return { registry, actionHandlers };
}
