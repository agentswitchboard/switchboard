import { isUnmodifiedPrimaryClick } from '@agent-collaboration/switchboard-ui/shell';
import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { buttonVariants } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import { ArrowRightIcon, CpuIcon } from 'lucide-react';
import type { MouseEvent, ReactElement } from 'react';

export type WorkspacesMachinesSummaryView =
	| { readonly kind: 'loading' }
	| {
			readonly kind: 'ready';
			readonly activeCount: number;
			readonly connectedCount: number;
			readonly revokedCount: number;
			readonly hasMore?: boolean | undefined;
	  }
	| { readonly kind: 'unavailable'; readonly message: string };

export interface WorkspacesMachinesSummaryProps {
	readonly view: WorkspacesMachinesSummaryView;
	/** Host-owned URL for the dedicated `/machines` page (never hardcoded in Layer 3A). */
	readonly machinesHref: string;
	/** Optional SPA navigation handler invoked on unmodified primary clicks. */
	readonly onOpenMachines?: (() => void) | undefined;
}

function renderMachineCounts(view: WorkspacesMachinesSummaryView): ReactElement {
	switch (view.kind) {
		case 'loading':
			return (
				<div role="status" aria-busy="true" aria-label="Loading machines summary">
					<Skeleton size="sm" />
				</div>
			);
		case 'unavailable':
			return (
				<Alert variant="destructive">
					<AlertDescription>{view.message}</AlertDescription>
				</Alert>
			);
		case 'ready': {
			const { activeCount, connectedCount, revokedCount, hasMore } = view;
			if (activeCount === 0 && revokedCount === 0)
				return <p className="text-sm text-muted-foreground">No machines enrolled yet.</p>;
			const suffix = hasMore === true ? '+' : '';
			return (
				<div className="flex flex-wrap items-center gap-2">
					<StatusBadge tone="positive">{`${activeCount}${suffix} active`}</StatusBadge>
					{connectedCount > 0 ? (
						<StatusBadge tone="positive" dot>{`${connectedCount}${suffix} connected`}</StatusBadge>
					) : null}
					{/* Aggregate historical count stays quiet neutral on overview; individual revoked rows render destructive red. */}
					{revokedCount > 0 ? (
						<StatusBadge tone="neutral">{`${revokedCount}${suffix} revoked`}</StatusBadge>
					) : null}
				</div>
			);
		}
		default:
			return view satisfies never;
	}
}

export function WorkspacesMachinesSummary(props: WorkspacesMachinesSummaryProps): ReactElement {
	const handleOpenMachines = (event: MouseEvent<HTMLAnchorElement>): void => {
		if (props.onOpenMachines === undefined || !isUnmodifiedPrimaryClick(event)) return;
		event.preventDefault();
		props.onOpenMachines();
	};
	return (
		<Card padding="md">
			<section
				data-workspaces-machines-summary=""
				aria-labelledby="workspaces-machines-heading"
				className="flex min-w-0 flex-col gap-3"
			>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex min-w-0 items-center gap-2">
						<CpuIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<h2 id="workspaces-machines-heading" className="text-sm font-semibold text-foreground">
							Machines
						</h2>
					</div>
					<a
						href={props.machinesHref}
						onClick={handleOpenMachines}
						className={buttonVariants({ variant: 'secondary', size: 'sm' })}
					>
						<span>Open Machines &amp; Map</span>
						<ArrowRightIcon aria-hidden="true" />
					</a>
				</div>
				{renderMachineCounts(props.view)}
			</section>
		</Card>
	);
}
