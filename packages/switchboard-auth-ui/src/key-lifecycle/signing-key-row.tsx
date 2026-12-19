import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { ConfirmedDestructiveButton } from '@agent-collaboration/switchboard-ui/ui/confirmed-destructive-button';
import { BanIcon, ArchiveIcon, KeyRoundIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import {
	evaluateSigningKeyActivateEligibility,
	evaluateSigningKeyRetireEligibility,
	evaluateSigningKeyRevokeEligibility,
	type SigningKeySummary,
} from './signing-key-model';
import type { SigningKeyLifecyclePanelProps } from './signing-key-panel-content';

const states = {
	active: ['Active', 'positive'],
	staged: ['Staged', 'warning'],
	grace: ['Grace', 'warning'],
	retired: ['Retired', 'neutral'],
	revoked: ['Revoked', 'destructive'],
} as const;

const decisions = {
	activate: {
		label: 'Activate',
		icon: KeyRoundIcon,
		progress: 'activating',
		effect: 'New tickets will be signed with this key.',
		consequence: 'The previous active key enters grace so existing tickets can expire.',
		reversibility: 'To replace this key, stage and activate another one.',
	},
	retire: {
		label: 'Retire',
		icon: ArchiveIcon,
		progress: 'retiring',
		effect: 'Remove this key from service.',
		consequence: 'The key stays in the history as retired.',
		reversibility: 'A retired key cannot be activated again.',
	},
	revoke: {
		label: 'Revoke',
		icon: BanIcon,
		progress: 'revoking',
		effect: 'Revoke this key immediately if it may be compromised.',
		consequence:
			'Tickets signed with this key will stop working. Revoking the active key stops new tickets until another key is active.',
		reversibility: 'Revocation is permanent.',
	},
} as const;
type RowProps = Pick<
	SigningKeyLifecyclePanelProps,
	'authority' | 'operation' | 'armDelayMs' | 'onAction'
> & { readonly item: SigningKeySummary };
function SigningKeyDecision(
	props: RowProps & { readonly action: keyof typeof decisions; readonly allowed: boolean },
): ReactElement {
	const { item, action, operation } = props;
	const { label, icon: Icon, progress, effect, consequence, reversibility } = decisions[action];
	return (
		<ConfirmedDestructiveButton
			label={label}
			armedLabel={'Confirm ' + action}
			armDelayMs={props.armDelayMs ?? 500}
			variant={
				action === 'activate' ? 'default' : action === 'retire' ? 'secondary' : 'destructive'
			}
			icon={<Icon aria-hidden="true" />}
			dialogSeverity={action === 'revoke' ? 'destructive' : 'warning'}
			dialogTitle={label + ' signing key?'}
			dialogDescription={effect}
			dialogTarget={{
				label: item.shortKid,
				metadata: [
					{ label: 'Key ID', value: item.kid, mono: true },
					{ label: 'Algorithm', value: item.algorithm },
				],
			}}
			dialogConsequences={[consequence]}
			dialogReversibility={reversibility}
			dialogConfirmIcon={<Icon className="size-3.5" aria-hidden="true" />}
			dialogConfirmLabel={label + ' key'}
			disabled={!props.allowed}
			pending={operation.kind === progress && 'kid' in operation && operation.kid === item.kid}
			onConfirm={(): void => props.onAction({ operation: action, kid: item.kid })}
		/>
	);
}
export function SigningKeyRow(props: RowProps): ReactElement {
	const { item, authority, operation } = props;
	const [label, variant] = states[item.status];
	const activate = evaluateSigningKeyActivateEligibility(item, authority, operation);
	const retire = evaluateSigningKeyRetireEligibility(item, authority, operation);
	const revoke = evaluateSigningKeyRevokeEligibility(item, authority, operation);
	const times = [
		['Staged', item.stagedAtLabel],
		['Activated', item.activatedAtLabel],
		['Entered grace', item.gracedAtLabel],
		['Retired', item.retiredAtLabel],
		['Revoked', item.revokedAtLabel],
	] as const;
	return (
		<li className="flex min-w-0 flex-col gap-3 py-4 first:pt-0 last:pb-0">
			<div className="flex flex-wrap items-center gap-2">
				<Badge variant={variant} dot>
					{label}
				</Badge>
				<h4 className="font-mono text-sm font-semibold wrap-anywhere">{item.shortKid}</h4>
				<span className="text-xs text-muted-foreground">{item.algorithm}</span>
			</div>
			<code className="block font-mono text-xs wrap-anywhere text-muted-foreground">
				{item.kid}
			</code>
			<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
				{times.map(([event, time]) =>
					time ? (
						<span key={event}>
							{event} {time}
						</span>
					) : null,
				)}
			</div>
			{item.status === 'staged' ? (
				<p className="text-sm tabular-nums">
					{item.stageReady
						? 'Ready to activate'
						: item.stageRemainingLabel
							? 'Ready to activate in ' + item.stageRemainingLabel
							: 'Waiting for propagation'}
				</p>
			) : null}
			{item.status === 'grace' ? (
				<p className="text-sm tabular-nums">
					{item.graceRemainingLabel
						? 'Ready to retire in ' + item.graceRemainingLabel
						: 'Ready to retire'}
				</p>
			) : null}
			{item.status === 'staged' && !item.retireReady && !retire.allowed ? (
				<p className="text-xs text-muted-foreground">{retire.reason}</p>
			) : null}
			{item.status !== 'revoked' ? (
				<div className="flex flex-wrap gap-2">
					{item.status === 'staged' ? (
						<SigningKeyDecision {...props} action="activate" allowed={activate.allowed} />
					) : null}
					{item.status === 'staged' || item.status === 'grace' ? (
						<SigningKeyDecision {...props} action="retire" allowed={retire.allowed} />
					) : null}
					<SigningKeyDecision {...props} action="revoke" allowed={revoke.allowed} />
				</div>
			) : null}
		</li>
	);
}
