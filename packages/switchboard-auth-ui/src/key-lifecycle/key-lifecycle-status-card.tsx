import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { ConfirmedDestructiveButton } from '@agent-collaboration/switchboard-ui/ui/confirmed-destructive-button';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import { RotateCwIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import {
	evaluateRotateEligibility,
	findActiveGeneration,
	idleKeyOperation,
	type KeyLifecycleAuthority,
	type KeyLifecycleOperationState,
	type KeyLifecycleScope,
	type KeyLifecycleSummary,
} from './key-lifecycle-model';

export interface KeyLifecycleStatusCardProps {
	readonly summary: KeyLifecycleSummary;
	readonly authority: KeyLifecycleAuthority;
	readonly operation?: KeyLifecycleOperationState;
	readonly armDelayMs?: number;
	readonly onRefresh?: (() => void) | undefined;
	readonly onRotate?: (() => void) | undefined;
}

export function RotateKeyButton(props: {
	readonly summary: KeyLifecycleSummary;
	readonly label: string;
	readonly armDelayMs?: number;
	readonly disabled: boolean;
	readonly operation: KeyLifecycleOperationState;
	readonly onRotate: () => void;
}): ReactElement {
	return (
		<ConfirmedDestructiveButton
			key={props.summary.activeGenerationId}
			label={props.label}
			armedLabel="Confirm rotate"
			variant="default"
			armedVariant="warning-solid"
			dialogSeverity="warning"
			{...(props.armDelayMs === undefined ? {} : { armDelayMs: props.armDelayMs })}
			icon={<RotateCwIcon aria-hidden="true" />}
			dialogTitle="Rotate key?"
			dialogDescription="Create a new active key generation for this scope."
			dialogTarget={{
				label: props.summary.scope.label,
				metadata: [
					{
						label: 'Current generation',
						value: props.summary.activeGenerationId ?? 'None',
						mono: true,
					},
				],
			}}
			dialogConsequences={[
				'New records use the new generation.',
				'Existing records need re-wrapping before you can retire the previous generation.',
			]}
			dialogReversibility="Rotation cannot be undone. Previous generations remain available for re-wrapping."
			dialogConfirmLabel="Rotate key"
			dialogConfirmIcon={<RotateCwIcon aria-hidden="true" />}
			pending={props.operation.kind === 'rotating'}
			pendingLabel="Rotating…"
			disabled={props.disabled}
			onConfirm={props.onRotate}
		/>
	);
}

export function KeyScopeHeading({ scope }: { readonly scope: KeyLifecycleScope }): ReactElement {
	return (
		<div className="flex min-w-0 flex-wrap items-center gap-2">
			<h3 className="text-sm font-semibold text-foreground">{scope.label}</h3>
			{scope.identifier !== null ? (
				<span className="min-w-0 max-w-full">
					<Badge mono>
						<span className="wrap-anywhere whitespace-normal">{scope.identifier}</span>
					</Badge>
				</span>
			) : null}
		</div>
	);
}

export function RefreshKeyStatus({
	onRefresh,
}: {
	readonly onRefresh: (() => void) | undefined;
}): ReactElement | null {
	if (!onRefresh) return null;
	return (
		<Button type="button" variant="ghost" size="sm" onClick={onRefresh}>
			<RotateCwIcon aria-hidden="true" />
			Refresh
		</Button>
	);
}

export function KeyLifecycleStatusCard({
	summary,
	authority,
	operation = idleKeyOperation,
	armDelayMs,
	onRefresh,
	onRotate,
}: KeyLifecycleStatusCardProps): ReactElement {
	const active = findActiveGeneration(summary);
	const eligibility = evaluateRotateEligibility(summary, authority, operation);
	const draining = summary.generations.filter(
		(generation) => generation.status === 'draining' && generation.wrappedRecords > 0,
	).length;
	return (
		<Card padding="md">
			<div className="flex min-w-0 flex-col gap-3 wrap-anywhere">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="flex min-w-0 flex-col gap-2">
						<KeyScopeHeading scope={summary.scope} />
						<div className="flex items-center gap-2">
							{active ? (
								<>
									<span className="text-xl font-semibold tracking-tight text-foreground">
										v{active.generationNumber}
									</span>
									<StatusBadge tone="positive" dot>
										Active
									</StatusBadge>
								</>
							) : (
								<Badge variant="warning">No active generation</Badge>
							)}
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<RefreshKeyStatus onRefresh={onRefresh} />
						<RotateKeyButton
							summary={summary}
							label="Rotate key"
							{...(armDelayMs === undefined ? {} : { armDelayMs })}
							disabled={!eligibility.allowed || !onRotate}
							operation={operation}
							onRotate={(): void => onRotate?.()}
						/>
					</div>
				</div>
				<dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground">
					<div>
						<dt className="text-faint-foreground">Custody</dt>
						<dd>{summary.custodySummary}</dd>
					</div>
					{active ? (
						<div>
							<dt className="text-faint-foreground">Root reference</dt>
							<dd className="font-mono">{active.rootKeyRef}</dd>
						</div>
					) : null}
					<div>
						<dt className="text-faint-foreground">Updated</dt>
						<dd>{summary.lastUpdatedLabel}</dd>
					</div>
					<div>
						<dt className="text-faint-foreground">Rotation mode</dt>
						<dd>On demand</dd>
					</div>
				</dl>
				<p className="text-xs text-muted-foreground">
					Rotations run on demand.
					{draining > 0
						? ` ${draining} older ${draining === 1 ? 'generation still has' : 'generations still have'} wrapped records to re-wrap on demand.`
						: null}
				</p>
			</div>
		</Card>
	);
}
