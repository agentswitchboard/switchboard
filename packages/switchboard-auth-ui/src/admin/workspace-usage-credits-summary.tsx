import { isUnmodifiedPrimaryClick } from '@agent-collaboration/switchboard-ui/shell';
import { Alert } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button, buttonVariants } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { cn } from 'cn';
import type { MouseEvent, ReactElement } from 'react';

import { formatCountdownMs } from '../shared/harness-countdown';
import { HARNESS_DISPLAY_LABELS } from '../shared/harness-labels';
import type { WorkspaceHarnessUsageSummary } from './workspace-harnesses-schema';

export interface WorkspaceUsageCreditsSummaryProps {
	readonly machinesHref?: string | undefined;
	readonly onOpenMachines?: (() => void) | undefined;
	readonly view:
		| { readonly kind: 'loading' }
		| { readonly kind: 'unavailable'; readonly message: string }
		| { readonly kind: 'ready'; readonly summary: WorkspaceHarnessUsageSummary };
}

function UsageCounts({ view }: WorkspaceUsageCreditsSummaryProps): ReactElement {
	switch (view.kind) {
		case 'loading':
			return (
				<div role="status" aria-label="Loading workspace usage" aria-busy="true">
					<Skeleton size="sm" />
				</div>
			);
		case 'unavailable':
			return <Alert variant="warning">{view.message}</Alert>;
		case 'ready': {
			const { summary } = view;
			const resetInMs =
				summary.earliestResetAtMs === null ? null : (summary.timeUntilEarliestResetMs ?? null);
			if (summary.totalProfiles === 0)
				return (
					<p className="text-xs text-muted-foreground">
						No harness accounts linked to this workspace yet.
					</p>
				);
			return (
				<>
					<div className="flex flex-wrap items-center gap-2">
						<Badge variant="positive">Usable {summary.usableProfiles}</Badge>
						<Badge>Blocked {summary.blockedProfiles}</Badge>
						<Badge variant={summary.creditsBlockedProfiles > 0 ? 'warning' : 'neutral'}>
							Credits turned off {summary.creditsBlockedProfiles}
						</Badge>
						{summary.earliestResetAtMs !== undefined &&
						(resetInMs !== null || summary.blockedProfiles > 0) ? (
							<Badge>
								{resetInMs === null
									? formatCountdownMs(null)
									: `Earliest reset · ${formatCountdownMs(resetInMs)}`}
							</Badge>
						) : null}
						{summary.floorProtectedProfiles !== undefined ? (
							<Badge>With a weekly reserve · {summary.floorProtectedProfiles}</Badge>
						) : null}
					</div>
					<div className="flex flex-wrap gap-2">
						{summary.harnesses.map(
							({
								harness,
								usableCount,
								totalCount,
								creditsBlockedCount,
							}: WorkspaceHarnessUsageSummary['harnesses'][number]): ReactElement => (
								<Badge
									key={harness}

									variant={creditsBlockedCount > 0 ? 'warning' : 'neutral'}
								>
									<span className="whitespace-normal">{`${HARNESS_DISPLAY_LABELS[harness]} ${usableCount}/${totalCount}${creditsBlockedCount > 0 ? ' · credits turned off' : ''}`}</span>
								</Badge>
							),
						)}
					</div>
				</>
			);
		}
		default:
			return view satisfies never;
	}
}
export function WorkspaceUsageCreditsSummary(
	props: WorkspaceUsageCreditsSummaryProps,
): ReactElement {
	return (
		<Card padding="md">
			<section aria-label="Usage and credits" className="flex min-w-0 flex-col gap-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 className="text-sm font-semibold text-foreground">Usage &amp; credits</h2>
					{props.machinesHref ? (
						<a
							href={props.machinesHref}
							className={cn(buttonVariants({ variant: 'secondary', size: 'xs' }))}
							onClick={(event: MouseEvent<HTMLAnchorElement>): void => {
								if (!props.onOpenMachines || !isUnmodifiedPrimaryClick(event)) return;
								event.preventDefault();
								props.onOpenMachines();
							}}
						>
							Manage on Machines
						</a>
					) : props.onOpenMachines ? (
						<Button type="button" size="xs" variant="secondary" onClick={props.onOpenMachines}>
							Manage on Machines
						</Button>
					) : null}
				</div>
				<UsageCounts {...props} />
			</section>
		</Card>
	);
}
