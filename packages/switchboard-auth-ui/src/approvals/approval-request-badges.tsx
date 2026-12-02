import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { BotIcon, CpuIcon, LayersIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import {
	formatOptionLifetime,
	type M2ApprovalProvenance,
	type OptionLifetime,
} from './approval-schema';

export interface ApprovalOriginBadgesProps {
	readonly workspace: string;
	readonly originKind: M2ApprovalProvenance['originKind'];
	/** `null` only for a Switchboard bot acting without a machine (approvals/R45). */
	readonly machineId: string | null;
}

/** Workspace chip, explicit Switchboard bot badge when applicable, and machine chip when present. */
export function ApprovalOriginBadges(props: ApprovalOriginBadgesProps): ReactElement {
	return (
		<div className="flex flex-wrap items-center gap-1.5" data-sb-origin={props.originKind}>
			<Badge variant="neutral" mono>
				<LayersIcon className="size-3.5 text-faint-foreground" aria-hidden="true" />
				<span>{props.workspace}</span>
			</Badge>
			{props.originKind === 'switchboard_bot' ? (
				<Badge variant="composer">
					<BotIcon className="size-3.5" aria-hidden="true" />
					<span>Switchboard bot</span>
				</Badge>
			) : null}
			{props.machineId !== null ? (
				<Badge variant="neutral" mono data-sb-machine-id={props.machineId}>
					<CpuIcon className="size-3.5 text-faint-foreground" aria-hidden="true" />
					<span>{props.machineId}</span>
				</Badge>
			) : null}
		</div>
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

/** Compact badge showing the formatted option lifetime (`lasts` / `whereKept`) clearly. */
export function OptionLifetimeBadge(props: { readonly lasts: OptionLifetime }): ReactElement {
	const lifetime = formatOptionLifetime(props.lasts);
	const variant = lifetime.unverified ? 'warning' : lifetime.persistent ? 'accent' : 'neutral';
	return <Badge variant={variant}>{lifetime.text}</Badge>;
}
