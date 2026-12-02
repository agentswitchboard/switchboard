import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { CpuIcon, LayersIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { formatOptionLifetime, type OptionLifetime } from './approval-schema';

export interface ApprovalOriginBadgesProps {
	readonly workspace: string;
	/** `null` only for a Switchboard bot acting without a machine (approvals/R45). */
	readonly machineId: string | null;
}

/** Workspace chip, plus the machine chip when the request came from a machine. */
export function ApprovalOriginBadges(props: ApprovalOriginBadgesProps): ReactElement {
	return (
		<>
			<Badge variant="neutral" mono>
				<LayersIcon className="size-3.5 text-faint-foreground" />
				<span>{props.workspace}</span>
			</Badge>
			{props.machineId !== null ? (
				<Badge variant="neutral" mono>
					<CpuIcon className="size-3.5 text-faint-foreground" />
					<span>{props.machineId}</span>
				</Badge>
			) : null}
		</>
	);
}

/**
 * Warns when an allow option outlives this request in a way the person should notice: kept in an
 * agent settings or rules file (`Persistent`) or a lifetime the adapter could not confirm
 * (`Not verified`). Renders nothing for ordinary lifetimes.
 */
export function OptionLifetimeWarningBadge(props: {
	readonly lasts: OptionLifetime;
}): ReactElement | null {
	const lifetime = formatOptionLifetime(props.lasts);
	if (lifetime.persistent) {
		return <Badge variant="accent">Persistent</Badge>;
	}
	if (lifetime.unverified) {
		return <Badge variant="warning">Not verified</Badge>;
	}
	return null;
}
