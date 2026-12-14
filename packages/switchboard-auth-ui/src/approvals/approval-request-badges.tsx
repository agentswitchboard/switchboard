import { Badge, badgeVariants } from '@agent-collaboration/switchboard-ui/ui/badge';
import { BotIcon, CpuIcon, LayersIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { formatDisplayIdentifier } from './approval-identifier';
import {
	formatOptionLifetime,
	type M2ApprovalProvenance,
	type OptionLifetime,
} from './approval-schema';

/** A record's provenance, or none at all when its source did not say (Central Release 1). */
export interface ApprovalOriginBadgesProps {
	readonly workspace?: string | undefined;
	readonly originKind?: M2ApprovalProvenance['originKind'] | undefined;
	/** `null` only for a Switchboard bot acting without a machine (approvals/R45). */
	readonly machineId?: string | null | undefined;
	readonly onSelectWorkspace?: (() => void) | undefined;
}

export function FilterableWorkspaceBadge(props: {
	readonly label: string;
	readonly title?: string;
	readonly onSelect?: (() => void) | undefined;
}): ReactElement {
	const content = (
		<>
			<LayersIcon className="size-3.5 shrink-0 text-current" aria-hidden="true" />
			<span className="min-w-0 break-all whitespace-normal">{props.label}</span>
		</>
	);
	if (props.onSelect === undefined) {
		return (
			<Badge variant="accent" mono title={props.title}>
				{content}
			</Badge>
		);
	}
	return (
		<button
			type="button"
			title={props.title}
			aria-label={`Filter by workspace: ${props.label}`}
			className={badgeVariants({
				variant: 'accent',
				mono: true,
				className:
					'max-w-full cursor-pointer text-left hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
			})}
			onClick={props.onSelect}
		>
			{content}
		</button>
	);
}

/**
 * Workspace chip, explicit Switchboard bot badge when applicable, and machine chip when present.
 * Renders nothing for a request without provenance rather than a placeholder origin.
 */
export function ApprovalOriginBadges(props: ApprovalOriginBadgesProps): ReactElement | null {
	if (props.originKind === undefined) return null;
	return (
		<div className="flex flex-wrap items-center gap-1.5" data-sb-origin={props.originKind}>
			{props.workspace !== undefined ? (
				<FilterableWorkspaceBadge label={props.workspace} onSelect={props.onSelectWorkspace} />
			) : null}
			{props.originKind === 'switchboard_bot' ? (
				<Badge variant="composer">
					<BotIcon className="size-3.5" aria-hidden="true" />
					<span>Switchboard bot</span>
				</Badge>
			) : null}
			{props.machineId !== null && props.machineId !== undefined ? (
				<Badge variant="neutral" mono title={props.machineId} data-sb-machine-id={props.machineId}>
					<CpuIcon className="size-3.5 text-faint-foreground" aria-hidden="true" />
					<span>{formatDisplayIdentifier(props.machineId)}</span>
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
