import { ArmedActionButton } from '@agent-collaboration/switchboard-ui/ui/armed-action-button';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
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
	armDelayMs = 500,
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
									<Badge variant="positive" dot>
										Active
									</Badge>
								</>
							) : (
								<Badge variant="warning">No active generation</Badge>
							)}
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<RefreshKeyStatus onRefresh={onRefresh} />
						<ArmedActionButton
							key={active?.generationId}
							label="Rotate key"
							armedLabel="Confirm rotate"
							pendingLabel="Rotating…"
							confirmedLabel="Rotated"
							variant="default"
							armDelayMs={armDelayMs}
							disabled={!eligibility.allowed || !onRotate}
							pending={operation.kind === 'rotating'}
							onConfirm={(): void => onRotate?.()}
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
