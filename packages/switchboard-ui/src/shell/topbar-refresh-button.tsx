import { cn } from 'cn';
import { RefreshCwIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Button } from '../ui/button';
import { IconTooltip } from '../ui/tooltip';

export interface TopbarRefreshButtonProps {
	readonly iconOnly?: boolean;
	readonly refreshing?: boolean;
	readonly disabled?: boolean;
	readonly label?: string;
	readonly onRefresh: () => void;
}

export function TopbarRefreshButton({
	iconOnly = false,
	refreshing = false,
	disabled = false,
	label = 'Refresh',
	onRefresh,
}: TopbarRefreshButtonProps): ReactElement {
	const busy = Boolean(refreshing || disabled);
	const button = (
		<Button
			type="button"
			variant={iconOnly ? 'topbar-control' : 'secondary'}
			size={iconOnly ? 'phone-control' : 'sm'}
			phoneHitbox={iconOnly}
			disabled={busy}
			aria-busy={refreshing || undefined}
			onClick={onRefresh}
		>
			<RefreshCwIcon
				aria-hidden="true"
				className={cn(
					iconOnly ? 'size-4' : 'size-3.5',
					refreshing && 'animate-spin motion-reduce:animate-none',
				)}
			/>
			<span className={iconOnly ? 'sr-only' : undefined}>{label}</span>
		</Button>
	);
	return iconOnly ? (
		<IconTooltip label={label} side="bottom">
			{button}
		</IconTooltip>
	) : (
		button
	);
}
