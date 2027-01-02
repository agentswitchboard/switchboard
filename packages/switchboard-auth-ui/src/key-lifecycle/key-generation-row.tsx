import type { StatusBadgeTone } from '@agent-collaboration/switchboard-ui';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { ConfirmedDestructiveButton } from '@agent-collaboration/switchboard-ui/ui/confirmed-destructive-button';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import {
	type LucideIcon,
	CheckCircle2Icon,
	ArchiveIcon,
	ClockIcon,
	Trash2Icon,
	RefreshCwIcon,
} from 'lucide-react';
import type { ReactElement } from 'react';

import {
	assertNever,
	computeRewrapProgress,
	evaluateRetireEligibility,
	evaluateRewrapEligibility,
	idleKeyOperation,
	type KeyGenerationStatus,
	type KeyGenerationSummary,
	type KeyLifecycleAuthority,
	type KeyLifecycleOperationState,
} from './key-lifecycle-model';

export interface KeyGenerationRowProps {
	readonly generation: KeyGenerationSummary;
	readonly activeGenerationId: string | null;
	readonly authority: KeyLifecycleAuthority;
	readonly operation?: KeyLifecycleOperationState;
	readonly armDelayMs?: number;
	readonly onRewrap?: ((generationId: string) => void) | undefined;
	readonly onRetire?: ((generationId: string) => void) | undefined;
}

export const KEY_GENERATION_STATUS_PRESENTATION = {
	active: { label: 'Active', variant: 'positive', Icon: CheckCircle2Icon },
	draining: { label: 'Re-wrapping', variant: 'warning', Icon: RefreshCwIcon },
	ready_to_retire: { label: 'Ready to retire', variant: 'warning', Icon: ClockIcon },
	retired: { label: 'Retired', variant: 'neutral', Icon: ArchiveIcon },
} satisfies Readonly<
	Record<KeyGenerationStatus, { label: string; variant: StatusBadgeTone; Icon: LucideIcon }>
>;
function GenerationBadge({ status }: { readonly status: KeyGenerationStatus }): ReactElement {
	const { variant, label, Icon } = KEY_GENERATION_STATUS_PRESENTATION[status];
	return (
		<StatusBadge tone={variant}>
			<Icon className="size-3" aria-hidden="true" />
			{label}
		</StatusBadge>
	);
}

export function RetireGenerationButton({
	generation,
	armDelayMs,
	label,
	onRetire,
}: {
	readonly generation: KeyGenerationSummary;
	readonly armDelayMs?: number;
	readonly label: string;
	readonly onRetire: (generationId: string) => void;
}): ReactElement {
	return (
		<ConfirmedDestructiveButton
			key={generation.generationId}
			label={label}
			armedLabel="Confirm retire"
			dialogTitle={`Retire key generation v${generation.generationNumber}?`}
			dialogDescription="Retiring this key generation is permanent and cannot be undone. Confirm that all records have finished re-wrapping before continuing."
			dialogTarget={{
				label: `v${generation.generationNumber}`,
				metadata: [
					{ label: 'Generation ID', value: generation.generationId, mono: true },
					{ label: 'Root key', value: generation.rootKeyRef, mono: true },
				],
			}}
			dialogConsequences={[
				'This generation can no longer wrap records.',
				'It remains in the generation history as retired.',
			]}
			dialogReversibility="Retired generations cannot be reactivated."
			dialogConfirmIcon={<Trash2Icon className="size-3.5" aria-hidden="true" />}
			dialogConfirmLabel="Retire permanently"
			{...(armDelayMs === undefined ? {} : { armDelayMs })}
			onConfirm={(): void => onRetire(generation.generationId)}
		/>
	);
}

function RewrapProgress({
	generation,
}: {
	readonly generation: KeyGenerationSummary;
}): ReactElement {
	const progress = computeRewrapProgress(generation);
	return (
		<div className="flex flex-col gap-1.5">
			<svg
				role="progressbar"
				aria-label={`Re-wrap progress for v${generation.generationNumber}`}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={progress.percent}
				className="h-2 w-full overflow-hidden rounded-full bg-accent"
			>
				<rect width={`${progress.percent}%`} height="100%" className="fill-current text-warning" />
			</svg>
			<p>
				{progress.completedRecords} of {progress.totalRecords} records re-wrapped ·{' '}
				{progress.remainingRecords} remaining
			</p>
		</div>
	);
}

function GenerationActivity({
	generation,
	activeGenerationId,
	authority,
	operation = idleKeyOperation,
	armDelayMs,
	onRewrap,
	onRetire,
}: KeyGenerationRowProps): ReactElement {
	const retire = evaluateRetireEligibility(generation, activeGenerationId, authority, operation);
	switch (generation.status) {
		case 'active':
			return (
				<p>
					{generation.wrappedRecords} {generation.wrappedRecords === 1 ? 'record' : 'records'}{' '}
					wrapped · Used for new writes
				</p>
			);
		case 'retired':
			return (
				<p className="text-faint-foreground">
					Retired{generation.retiredAtLabel === null ? '' : ` ${generation.retiredAtLabel}`} · Kept
					for audit history
				</p>
			);
		case 'draining': {
			const rewrap = evaluateRewrapEligibility(
				generation,
				activeGenerationId,
				authority,
				operation,
			);
			const batch =
				operation.kind === 'rewrapping' && operation.generationId === generation.generationId
					? operation
					: undefined;
			return (
				<>
					<div className="flex w-full min-w-0 flex-col gap-1.5 sm:flex-1">
						<RewrapProgress generation={generation} />
						{batch?.batchNote ? <p role="status">{batch.batchNote}</p> : null}
						{!retire.allowed ? <p className="text-faint-foreground">{retire.reason}</p> : null}
					</div>
					<Button
						type="button"
						size="sm"
						variant="secondary"
						disabled={!rewrap.allowed || !onRewrap}
						onClick={(): void => onRewrap?.(generation.generationId)}
					>
						{batch ? (
							<>
								<Spinner aria-hidden="true" />
								Re-wrapping…
							</>
						) : (
							<>
								<RefreshCwIcon className="size-3.5" aria-hidden="true" />
								Continue re-wrap
							</>
						)}
					</Button>
				</>
			);
		}
		case 'ready_to_retire':
			if (operation.kind === 'retiring' && operation.generationId === generation.generationId)
				return (
					<p role="status" className="flex items-center gap-2">
						<Spinner aria-hidden="true" />
						Retiring…
					</p>
				);
			if (!retire.allowed) return <p className="text-warning">{retire.reason}</p>;
			return (
				<>
					<p>0 records remaining. Safe to retire permanently.</p>
					{onRetire ? (
						<RetireGenerationButton
							generation={generation}
							{...(armDelayMs === undefined ? {} : { armDelayMs })}
							label={`Retire v${generation.generationNumber}`}
							onRetire={onRetire}
						/>
					) : null}
				</>
			);
		default:
			return assertNever(generation.status);
	}
}

export function KeyGenerationRow(props: KeyGenerationRowProps): ReactElement {
	const { generation } = props;
	return (
		<li className="flex min-w-0 flex-col gap-3 py-4 text-xs wrap-anywhere text-muted-foreground first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:gap-5">
			<div className="flex min-w-0 flex-col gap-1.5 sm:w-2/5">
				<div className="flex flex-wrap items-center gap-2">
					<h4 className="text-sm font-semibold text-foreground">v{generation.generationNumber}</h4>
					<GenerationBadge status={generation.status} />
					<span className="font-mono">{generation.generationId}</span>
				</div>
				<p className="text-faint-foreground">Created {generation.createdAtLabel}</p>
				<p>
					Custody: {generation.custodyLabel} · Root:{' '}
					<span className="font-mono">{generation.rootKeyRef}</span>
				</p>
			</div>
			<div className="flex min-w-0 flex-col items-start gap-3 sm:flex-1 sm:flex-row sm:items-center sm:justify-between">
				<GenerationActivity {...props} />
			</div>
		</li>
	);
}
