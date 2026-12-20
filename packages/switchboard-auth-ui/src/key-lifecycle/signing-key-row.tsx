import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { ConfirmedDestructiveButton } from '@agent-collaboration/switchboard-ui/ui/confirmed-destructive-button';
import { BanIcon, ArchiveIcon, KeyRoundIcon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

import {
	evaluateSigningKeyActivateEligibility,
	evaluateSigningKeyRetireEligibility,
	evaluateSigningKeyRevokeEligibility,
	type SigningKeyLifecycleSummary,
	type SigningKeySummary,
} from './signing-key-model';
import type { SigningKeyLifecyclePanelProps } from './signing-key-panel-content';

const states = {
	active: ['Active', 'positive'],
	staged: ['Staged', 'warning'],
	grace: ['Previous key (phasing out)', 'warning'],
	retired: ['Retired', 'neutral'],
	revoked: ['Revoked', 'destructive'],
} as const;

type RowProps = Pick<
	SigningKeyLifecyclePanelProps,
	'authority' | 'operation' | 'onAction' | 'armDelayMs' | 'onCopyId'
> & { readonly item: SigningKeySummary; readonly summary: SigningKeyLifecycleSummary };

interface DecisionProps extends RowProps {
	readonly action: 'activate' | 'retire' | 'revoke';
	readonly allowed: boolean;
}

function describeDecision({ item, action, summary }: DecisionProps): {
	readonly label: string;
	readonly description: string;
	readonly consequence: string;
} {
	switch (action) {
		case 'activate':
			return {
				label: 'Activate key',
				description: 'Makes this key active for new workspace access.',
				consequence: summary.activeKid
					? 'Your current active key moves to a phasing-out period so existing connections stay up.'
					: 'Connected machines and agents can open workspaces using the new key.',
			};
		case 'retire':
			return item.status === 'staged'
				? {
						label: 'Cancel staged key',
						description:
							'Cancel this staged key? It has never signed anything and will be discarded cleanly without issuing a revocation alert.',
						consequence: 'The key stays in the history as retired.',
					}
				: {
						label: 'Retire previous key',
						description: 'Remove this previous key from service.',
						consequence: 'The key stays in the history as retired.',
					};
		case 'revoke':
			return item.status === 'active'
				? {
						label: 'Revoke active key',
						description:
							'Emergency only: immediately stops this key from signing and invalidates its tickets.',
						consequence:
							'Connected machines and agents cannot open ' +
							summary.scope.label +
							' workspaces until a new key is staged and activated (at least 10 minutes unless a staged key is already ready).',
					}
				: {
						label: 'Revoke immediately',
						description:
							'Emergency only: immediately invalidates any active connections still using this previous key.',
						consequence: 'This stops acceptance of the previous key before its normal retirement.',
					};
		default:
			return action satisfies never;
	}
}

function SigningKeyDecision(props: DecisionProps): ReactElement {
	const { item, action, operation } = props;
	const { label, description, consequence } = describeDecision(props);
	const activating = action === 'activate';
	const revoking = action === 'revoke';
	const Icon = activating ? KeyRoundIcon : revoking ? BanIcon : ArchiveIcon;
	const progress = activating ? 'activating' : revoking ? 'revoking' : 'retiring';
	return (
		<ConfirmedDestructiveButton
			label={label}
			armedLabel={'Confirm ' + label.toLowerCase()}
			armDelayMs={props.armDelayMs ?? 500}
			variant={revoking ? 'destructive' : activating && props.allowed ? 'default' : 'secondary'}
			icon={<Icon aria-hidden="true" />}
			dialogSeverity={revoking ? 'destructive' : 'warning'}
			dialogTitle={label + '?'}
			dialogDescription={description}
			dialogTarget={{
				label: 'Key ' + item.shortKid,
				metadata: [
					{ label: 'Key ID', value: item.kid, mono: true },
					{ label: 'Algorithm', value: item.algorithm },
				],
			}}
			dialogConsequences={[consequence]}
			dialogReversibility={
				revoking
					? 'Revocation is permanent.'
					: activating
						? 'To replace this key, prepare and activate another one.'
						: 'A retired key cannot be activated again.'
			}
			dialogConfirmIcon={<Icon className="size-3.5" aria-hidden="true" />}
			dialogConfirmLabel={label}
			disabled={!props.allowed}
			pending={operation.kind === progress && operation.kid === item.kid}
			onConfirm={() => props.onAction({ operation: action, kid: item.kid })}
		/>
	);
}

function CopyIdentifier({
	onCopyId,
	label,
	value,
}: {
	readonly onCopyId: SigningKeyLifecyclePanelProps['onCopyId'];
	readonly label: string;
	readonly value: string;
}): ReactElement {
	const [feedback, setFeedback] = useState('Copy');
	async function copyIdentifier(): Promise<void> {
		try {
			await onCopyId(value);
			setFeedback('Copied');
		} catch {
			setFeedback('Select and copy manually');
		}
	}
	return (
		<div className="flex flex-wrap items-center gap-2">
			<span>{label}</span>
			<code className="select-all">{value}</code>
			<Button
				type="button"
				size="xs"
				variant="outline"
				aria-label={'Copy ' + label}
				onClick={() => {
					void copyIdentifier();
				}}
			>
				{feedback}
			</Button>
		</div>
	);
}

export function SigningKeyRow(props: RowProps): ReactElement {
	const { item, authority, operation } = props;
	const [label, variant] = states[item.status];
	const organizationId = props.summary.scope.identifier;
	const times = [
		['Prepared', item.stagedAtLabel],
		['Ready for activation', item.stageReadyAtLabel],
		['Activated', item.activatedAtLabel],
		['Phasing out since', item.gracedAtLabel],
		['Last issued ticket expires', item.lastIssuedExpiresAtLabel],
		['Retirable', item.earliestRetireAtLabel ?? item.graceEndsAtLabel],
		['Retired', item.retiredAtLabel],
		['Revoked', item.revokedAtLabel],
	] as const;
	return (
		<li className="flex min-w-0 flex-col gap-2 py-4 first:pt-0 last:pb-0">
			<div className="flex flex-wrap items-center gap-2">
				<Badge variant={variant} dot>
					{label}
				</Badge>
				<h4 className="font-mono text-sm font-semibold">Key {item.shortKid}</h4>
				<span className="text-xs text-muted-foreground">· {item.algorithm}</span>
			</div>
			{item.status === 'grace' ? (
				<p className="text-sm tabular-nums">
					{item.retireReady
						? 'Safe to retire now.'
						: 'Still accepted for existing connections until ' + item.graceEndsAtLabel + '.'}
				</p>
			) : null}
			<details className="text-xs text-muted-foreground">
				<summary className="cursor-pointer py-1">Technical details</summary>
				<div className="flex flex-col gap-2 py-2 tabular-nums">
					<CopyIdentifier onCopyId={props.onCopyId} label="Key ID" value={item.kid} />
					{organizationId ? (
						<CopyIdentifier
							onCopyId={props.onCopyId}
							label="Organization ID"
							value={organizationId}
						/>
					) : null}
					<span>
						Algorithm {item.algorithm} · Generation {item.lifecycleGeneration}
					</span>
					{times.map(([event, time]) =>
						time ? (
							<span key={event}>
								{event} {time}
							</span>
						) : null,
					)}
				</div>
			</details>
			{item.status === 'staged' || item.status === 'grace' || item.status === 'active' ? (
				<div className="flex flex-wrap gap-2">
					{item.status === 'staged' ? (
						item.stageReady ? (
							<SigningKeyDecision
								{...props}
								action="activate"
								allowed={evaluateSigningKeyActivateEligibility(item, authority, operation).allowed}
							/>
						) : (
							<Button type="button" size="sm" variant="secondary" disabled>
								<span className="tabular-nums">
									{item.stageRemainingLabel ? 'Ready in ' + item.stageRemainingLabel : 'Syncing…'}
								</span>
							</Button>
						)
					) : null}
					{item.status === 'staged' || item.status === 'grace' ? (
						item.status === 'grace' && !item.retireReady ? (
							<Button type="button" size="sm" variant="secondary" disabled>
								<span className="tabular-nums">Retirable in {item.graceRemainingLabel}</span>
							</Button>
						) : (
							<SigningKeyDecision
								{...props}
								action="retire"
								allowed={evaluateSigningKeyRetireEligibility(item, authority, operation).allowed}
							/>
						)
					) : null}
					{item.status !== 'staged' ? (
						<SigningKeyDecision
							{...props}
							action="revoke"
							allowed={evaluateSigningKeyRevokeEligibility(item, authority, operation).allowed}
						/>
					) : null}
				</div>
			) : null}
		</li>
	);
}
