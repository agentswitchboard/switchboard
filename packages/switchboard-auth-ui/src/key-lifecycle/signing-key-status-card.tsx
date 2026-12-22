import type { SemanticTone } from '@agent-collaboration/switchboard-ui';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { type LucideIcon, RefreshCwIcon, KeyRoundIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import {
	evaluateSigningKeyStageEligibility,
	type SigningKeyLifecycleSummary,
} from './signing-key-model';
import type { SigningKeyLifecyclePanelProps } from './signing-key-panel-content';

type SigningKeyHeadlineState = 'active' | 'first' | 'previous' | 'paused';
const createKey = {
	tone: 'warning',
	actionLabel: 'Create new key',
	busyLabel: 'Creating key…',
	ActionIcon: KeyRoundIcon,
} as const;
export const SIGNING_KEY_HEADLINE_PRESENTATION = {
	active: {
		heading: 'Active and healthy',
		description: () =>
			'Connected machines and services are using this key normally. Rotate only on a schedule or if you want a fresh key.',
		tone: 'positive',
		actionLabel: 'Rotate key',
		busyLabel: 'Preparing rotation…',
		ActionIcon: RefreshCwIcon,
	},
	first: {
		...createKey,
		heading: 'No active signing key yet',
		description: () =>
			'New organizations set one up automatically when their first machine connects, or you can create your first key now.',
		actionLabel: 'Create first key',
	},
	previous: {
		...createKey,
		heading: 'No active signing key — previous key phasing out',
		description: () =>
			'New workspace access is paused while existing connections finish using the previous key. Create and activate a new key to restore full access.',
	},
	paused: {
		...createKey,
		heading: 'No active signing key — workspace access is paused',
		description: (scope: string) =>
			'Machines and agents cannot open ' +
			scope +
			' workspaces until you create and activate a new key.',
	},
} satisfies Readonly<
	Record<
		SigningKeyHeadlineState,
		{
			heading: string;
			description: (scope: string) => string;
			tone: SemanticTone;
			actionLabel: string;
			busyLabel: string;
			ActionIcon: LucideIcon;
		}
	>
>;
export function SigningKeyStatusCard(
	props: SigningKeyLifecyclePanelProps & { readonly summary: SigningKeyLifecycleSummary },
): ReactElement {
	const { summary, operation, authority } = props;
	const { keys, scope } = summary;
	const active = summary.activeKid !== null;
	const staged = keys.find((item) => item.status === 'staged');
	if (staged) {
		const ready = staged.stageReady;
		const heading = active ? 'Rotation in progress' : ready ? 'Setup ready' : 'Setup in progress';
		return (
			<Card padding="md">
				<div className="flex flex-col gap-3">
					<h3 className="text-sm font-semibold">
						{heading} · Step {ready ? 3 : 2} of 3
					</h3>
					<ol className="flex flex-col gap-1.5 text-sm text-muted-foreground">
						<li className="text-positive">1. Prepare key ✓</li>
						{ready ? (
							<li className="text-positive">2. Synced ✓</li>
						) : (
							<li aria-current="step" className="font-medium text-primary-text">
								2. Sync to connected machines and services
								{staged.stageRemainingLabel ? (
									<span className="tabular-nums"> ({staged.stageRemainingLabel} left)</span>
								) : null}
							</li>
						)}
						<li
							aria-current={ready ? 'step' : undefined}
							className={ready ? 'font-medium text-primary-text' : undefined}
						>
							3. Activate key
						</li>
					</ol>
					{!ready ? <p className="text-sm text-muted-foreground">{props.syncExplanation}</p> : null}
					{active ? (
						<p className="text-sm">
							Your current active key keeps serving {scope.label} until you activate the new key.
						</p>
					) : null}
				</div>
			</Card>
		);
	}
	const first = keys.length === 0;
	const previous = keys.some((item) => item.status === 'grace');
	const { heading, description, tone, ActionIcon, actionLabel, busyLabel } =
		SIGNING_KEY_HEADLINE_PRESENTATION[
			active ? 'active' : first ? 'first' : previous ? 'previous' : 'paused'
		];
	const staging = operation.kind === 'staging';
	const allowed = evaluateSigningKeyStageEligibility(summary, authority, operation).allowed;
	return (
		<Card padding="md">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
					<h3
						className={
							tone === 'positive'
								? 'text-sm font-semibold text-positive'
								: 'text-sm font-semibold text-warning'
						}
					>
						{heading}
					</h3>
					<p className="text-sm text-muted-foreground">{description(scope.label)}</p>
				</div>
				<Button
					type="button"
					size="sm"
					variant={active || !allowed ? 'secondary' : 'default'}
					disabled={!allowed}
					aria-busy={staging || undefined}
					onClick={() => props.onAction({ operation: 'stage' })}
				>
					{staging ? <Spinner aria-hidden="true" /> : <ActionIcon aria-hidden="true" />}
					{staging ? busyLabel : actionLabel}
				</Button>
			</div>
		</Card>
	);
}
