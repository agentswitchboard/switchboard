import { EntityChip } from '@agent-collaboration/switchboard-ui/ui/entity-chip';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import { LockIcon, PlugIcon } from 'lucide-react';
import type { ReactElement } from 'react';

/** Marks a Switchboard Tool Portal approval as a neutral entity chip. */
export function PortalBadge(): ReactElement {
	return (
		<EntityChip kind="neutral" data-sb-portal-badge="">
			<PlugIcon className="size-3 shrink-0" aria-hidden="true" />
			<span>Portal</span>
		</EntityChip>
	);
}

/** Marks an approval for a personal account, which its owner alone may decide. */
export function OnlyYouBadge(): ReactElement {
	return (
		<StatusBadge tone="warning" data-sb-only-you="">
			<LockIcon className="size-3 shrink-0" aria-hidden="true" />
			<span>Only you</span>
		</StatusBadge>
	);
}
