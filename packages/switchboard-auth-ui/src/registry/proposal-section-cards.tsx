import {
	resolveTrustedTargetById,
	type TrustedDestructiveTarget,
} from '@agent-collaboration/switchboard-genui';
import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { Textarea } from '@agent-collaboration/switchboard-ui/ui/textarea';
import {
	AlertCircleIcon,
	AlertTriangleIcon,
	FolderPlusIcon,
	KeyRoundIcon,
	Trash2Icon,
	XIcon,
} from 'lucide-react';
import { useState, type ReactElement } from 'react';

import type {
	KnownPasskeySummary,
	SwitchboardProposalPayload,
} from '../catalog/switchboard-catalog';

export interface ProposalSubmitInput {
	readonly proposalId: string;
	readonly payload: SwitchboardProposalPayload;
	readonly advisoryTitle: string;
	readonly confirmLabel: string;
}

export function CreateWorkspaceProposalFields(props: {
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
	readonly onSubmit: (input: ProposalSubmitInput) => void;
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

export function RemovePasskeyProposalCard(props: {
	readonly proposalId: string;
	readonly passkeyId: string;
	readonly confirmLabel: string;
	readonly knownPasskeys: readonly KnownPasskeySummary[];
	readonly errorMessage: string | null;
	readonly submitting: boolean;
	readonly onDiscard: (proposalId: string) => void;
	readonly onSubmit: (input: ProposalSubmitInput) => void;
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
