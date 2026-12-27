import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { LockIcon, PlugIcon } from 'lucide-react';
import type { ReactElement } from 'react';

/** Marks a Switchboard Tool Portal approval. Teal is its kind; its status keeps the semantic tones. */
export function PortalBadge(): ReactElement {
	return (
		<span data-sb-portal-badge="" className="portal-badge">
			<PlugIcon className="size-3 shrink-0" aria-hidden="true" />
			<span>Portal</span>
		</span>
	);
}

/** Marks an approval for a personal account, which its owner alone may decide. */
export function OnlyYouBadge(): ReactElement {
	return (
		<Badge variant="warning" data-sb-only-you="">
			<LockIcon className="size-3 shrink-0" aria-hidden="true" />
			<span>Only you</span>
		</Badge>
	);
}
